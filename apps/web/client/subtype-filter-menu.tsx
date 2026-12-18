import * as Menu from "@radix-ui/react-dropdown-menu";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { tagChoices } from "./tag-query.ts";
import { plannerGoalsQuery } from "./planner-goal-query.ts";
import { tagKey } from "@2do/api/plan";
import { Check, Hash, ListFilter, Target } from "lucide-react";
import { useTaskPlugins } from "./task-plugin-api.ts";
import { TaskTypeIcon } from "./task-type-icon.tsx";
import { noSubtypeFilter, type SubtypeFilter } from "./planner-task-filter.ts";
import "./subtype-filter.css";

export type FilterResultsState = { loading: boolean; filterError?: string; retry: () => void };

export function TaskFilterFeedback({
  results,
  empty,
  message,
  clear,
}: {
  results: FilterResultsState;
  empty: boolean;
  message: string;
  clear: () => void;
}) {
  if (results.filterError)
    return (
      <p className="filter-feedback" role="alert">
        Couldn’t load all task matches. <button onClick={results.retry}>Retry</button>
      </p>
    );
  if (results.loading)
    return (
      <p className="filter-feedback" role="status">
        Filtering tasks…
      </p>
    );
  return empty ? (
    <p className="filter-feedback" role="status">
      {message} <button onClick={clear}>Clear filter</button>
    </p>
  ) : null;
}

function optionKey(id: string) {
  return id.startsWith("#") ? tagKey(id) : id;
}

function useFilterCatalog(open: boolean, filter: SubtypeFilter) {
  const tags = useQuery({ ...tagChoices, enabled: open });
  const goals = useQuery({
    ...plannerGoalsQuery,
    enabled: open || filter.ids.some((id) => id.startsWith("goal:")),
  });
  const { plugins, error, retry } = useTaskPlugins();
  const types =
    plugins?.filter((plugin) => plugin.enabled).flatMap((plugin) => plugin.subtypes) ?? [];
  const labels = new Map(
    plugins?.flatMap((plugin) => plugin.subtypes.map((type) => [type.id, type.label] as const)),
  );
  const choices = [
    ...(tags.data ?? []).map((label) => ({ id: "#" + label, label, Icon: Hash })),
    ...(goals.data ?? [])
      .filter((g) => !g.achieved || g.links.length)
      .map((goal) => ({ id: "goal:" + goal.id, label: goal.title, Icon: Target })),
  ];
  const known = new Set(types.map((type) => type.id));
  for (const choice of choices) {
    known.add(optionKey(choice.id));
    labels.set(optionKey(choice.id), choice.label);
  }
  const selected = filter.ids.map(
    (id) => labels.get(optionKey(id)) ?? (id.startsWith("goal:") ? "Goal" : id),
  );
  const unavailable = filter.ids.filter((id) => !known.has(optionKey(id)));
  return { selected, unavailable, labels, types, choices, plugins, error, retry, tags, goals };
}

export function SubtypeFilterMenu({
  filter,
  change,
}: {
  filter: SubtypeFilter;
  change: (filter: SubtypeFilter) => void;
}) {
  const [open, setOpen] = useState(false);
  const { selected, unavailable, labels, types, choices, plugins, error, retry, tags, goals } =
    useFilterCatalog(open, filter);
  const checked = new Set(filter.ids.map(optionKey));
  function toggle(id: string) {
    const key = optionKey(id);
    const ids = checked.has(key)
      ? filter.ids.filter((v) => optionKey(v) !== key)
      : [...filter.ids, id];
    change(ids.length ? { ...filter, ids } : noSubtypeFilter);
  }
  const label = selected.join(filter.match === "all" ? " and " : " or ");
  return (
    <Menu.Root modal={false} open={open} onOpenChange={setOpen}>
      <Menu.Trigger
        className="subtype-filter-trigger"
        aria-label="Filter by tag, goal or task subtype"
        aria-description={label || undefined}
        title={label || "Filter by tag, goal or task subtype"}
        data-active={selected.length > 0 || undefined}
      >
        <ListFilter size={15} aria-hidden="true" />
        <span>{selected[0] ?? "Filter"}</span>
        {selected.length > 1 && <small>+{selected.length - 1}</small>}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="subtype-filter-menu"
          aria-label="Task filters"
          align="end"
          sideOffset={5}
          collisionPadding={8}
        >
          {!!selected.length && (
            <>
              <Menu.Item onSelect={() => change(noSubtypeFilter)}>Clear filter</Menu.Item>
              <Menu.Separator />
            </>
          )}
          {selected.length > 1 && (
            <>
              <Menu.RadioGroup
                value={filter.match}
                onValueChange={(match) =>
                  change({ ...filter, match: match === "any" ? "any" : "all" })
                }
              >
                {(["all", "any"] as const).map((mode) => (
                  <Menu.RadioItem
                    key={mode}
                    value={mode}
                    onSelect={(event) => event.preventDefault()}
                  >
                    Match {mode} selected
                    <Menu.ItemIndicator>
                      <Check size={14} />
                    </Menu.ItemIndicator>
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
              <Menu.Separator />
            </>
          )}
          <Menu.Label>Tags and goals</Menu.Label>
          {tags.error && <Menu.Item onSelect={() => void tags.refetch()}>Retry tags</Menu.Item>}
          {goals.error && <Menu.Item onSelect={() => void goals.refetch()}>Retry goals</Menu.Item>}
          {choices.map(({ id, label, Icon }) => (
            <Menu.CheckboxItem
              key={id}
              checked={checked.has(optionKey(id))}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={() => toggle(id)}
            >
              <Icon size={14} aria-hidden="true" />
              {label}
              <Menu.ItemIndicator>
                <Check size={14} />
              </Menu.ItemIndicator>
            </Menu.CheckboxItem>
          ))}
          {!choices.length && (
            <p>
              {tags.isPending || goals.isPending ? "Loading…" : "Add a tag or goal from any task."}
            </p>
          )}
          <Menu.Separator />
          <Menu.Label>Task subtypes</Menu.Label>
          {error && <Menu.Item onSelect={retry}>Couldn’t load types · Retry</Menu.Item>}
          {!plugins && !error && <p role="status">Loading types…</p>}
          {plugins && !types.length && <p>No enabled task subtypes.</p>}
          {types.map((type) => (
            <Menu.CheckboxItem
              key={type.id}
              checked={checked.has(type.id)}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={() => toggle(type.id)}
            >
              <TaskTypeIcon icon={type.icon} />
              {type.label}
              <Menu.ItemIndicator>
                <Check size={14} />
              </Menu.ItemIndicator>
            </Menu.CheckboxItem>
          ))}
          {plugins &&
            unavailable.map((id) => (
              <Menu.CheckboxItem
                key={id}
                checked
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={() => toggle(id)}
              >
                {labels.get(id) ?? id} (unavailable)
                <Menu.ItemIndicator>
                  <Check size={14} />
                </Menu.ItemIndicator>
              </Menu.CheckboxItem>
            ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
