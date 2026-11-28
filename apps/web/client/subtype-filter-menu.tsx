import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ListFilter } from "lucide-react";
import { useTaskPlugins } from "./task-plugin-api.ts";
import { TaskTypeIcon } from "./task-type-icon.tsx";
import { noSubtypeFilter, type SubtypeFilter } from "./planner-task-filter.ts";
import "./subtype-filter.css";

export type FilterResultsState = { loading: boolean; filterError?: string; retry: () => void };

export function TaskFilterFeedback({ results, empty, message, clear }: {
  results: FilterResultsState; empty: boolean; message: string; clear: () => void;
}) {
  if (results.filterError) return <p className="filter-feedback" role="alert">
    Couldn’t load all task matches. <button onClick={results.retry}>Retry</button>
  </p>;
  if (results.loading) return <p className="filter-feedback" role="status">Filtering tasks…</p>;
  return empty ? <p className="filter-feedback" role="status">{message} <button onClick={clear}>Clear filter</button></p> : null;
}

export function SubtypeFilterMenu({ filter, change }: { filter: SubtypeFilter; change: (filter: SubtypeFilter) => void }) {
  const { plugins, error, retry } = useTaskPlugins();
  const types = plugins?.filter(plugin => plugin.enabled).flatMap(plugin => plugin.subtypes) ?? [];
  const labels = new Map(plugins?.flatMap(plugin => plugin.subtypes.map(type => [type.id, type.label] as const)));
  const selected = filter.ids.map(id => labels.get(id) ?? id);
  const unavailable = filter.ids.filter(id => !types.some(type => type.id === id));
  function toggle(id: string) {
    const ids = filter.ids.includes(id) ? filter.ids.filter(current => current !== id) : [...filter.ids, id];
    change(ids.length ? { ...filter, ids } : noSubtypeFilter);
  }
  return <Menu.Root modal={false}>
    <Menu.Trigger className="subtype-filter-trigger" aria-label="Filter by task subtype"
      aria-description={selected.length ? selected.join(filter.match === "all" ? " and " : " or ") : undefined}
      title={selected.length ? selected.join(filter.match === "all" ? " and " : " or ") : "Filter by task subtype"}
      data-active={selected.length > 0 || undefined}>
      <ListFilter size={15} aria-hidden="true" />
      <span>{selected[0] ?? "Filter"}</span>
      {selected.length > 1 && <small>+{selected.length - 1}</small>}
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Content className="subtype-filter-menu" aria-label="Task subtype filter" align="end" sideOffset={5} collisionPadding={8}>
        <Menu.Label>Task subtypes</Menu.Label>
        {error && <Menu.Item onSelect={retry}>Couldn’t load types · Retry</Menu.Item>}
        {!plugins && !error && <p role="status">Loading types…</p>}
        {plugins && !types.length && <p>No enabled task subtypes.</p>}
        {types.map(type => <Menu.CheckboxItem key={type.id} checked={filter.ids.includes(type.id)}
          onSelect={event => event.preventDefault()} onCheckedChange={() => toggle(type.id)}>
          <TaskTypeIcon icon={type.icon} />{type.label}
          <Menu.ItemIndicator><Check size={14} /></Menu.ItemIndicator>
        </Menu.CheckboxItem>)}
        {plugins && unavailable.map(id => <Menu.CheckboxItem key={id} checked onSelect={event => event.preventDefault()} onCheckedChange={() => toggle(id)}>
          {labels.get(id) ?? id} (unavailable)<Menu.ItemIndicator><Check size={14} /></Menu.ItemIndicator>
        </Menu.CheckboxItem>)}
        {selected.length > 1 && <>
          <Menu.Separator />
          <Menu.RadioGroup value={filter.match} onValueChange={match => change({ ...filter, match: match === "any" ? "any" : "all" })}>
            {(["all", "any"] as const).map(mode => <Menu.RadioItem key={mode} value={mode} onSelect={event => event.preventDefault()}>
              Match {mode} selected<Menu.ItemIndicator><Check size={14} /></Menu.ItemIndicator>
            </Menu.RadioItem>)}
          </Menu.RadioGroup>
        </>}
        {!!selected.length && <><Menu.Separator /><Menu.Item onSelect={() => change(noSubtypeFilter)}>Clear filter</Menu.Item></>}
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>;
}
