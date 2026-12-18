import { Menu } from "@base-ui/react/menu";
import {
  CalendarDays,
  Check,
  ChevronDown,
  CornerDownLeft,
  Hash,
  Inbox,
  ListChecks,
  ListFilter,
  Plus,
  Search,
  X,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { Plan, Task } from "@2do/api/plan";
import { api, queryClient } from "./query.ts";
import { dayKey, dueLabel } from "./calendar.ts";
import { backlogItems, taskViews, type TaskView } from "./backlog.ts";
import type { Mutate } from "./use-plan.ts";
import { TaskCheckbox } from "./task-status-picker.tsx";
import { TaskMenu } from "./task-menu.tsx";
import { PlannerDatePicker } from "./planner-date-picker.tsx";
import { Button } from "./ui/button.tsx";
import { FindTime } from "./find-time.tsx";
import "./planning.css";
import "./backlog.css";

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
type Props = {
  plan: Plan;
  update: Mutate["updateTask"];
  busy: boolean;
  inspect: (t: Task) => void;
  date: string;
};

function FilterMenu({
  label,
  value,
  options,
  choose,
  count,
}: {
  label: string;
  value: string;
  options: readonly string[];
  choose: (v: string) => void;
  count?: number;
}) {
  const Icon = count === undefined ? Hash : ListFilter;
  return (
    <Menu.Root>
      <Menu.Trigger className="backlog-filter" aria-label={label + ", " + (value || "All tags")}>
        <Icon aria-hidden="true" size={15} />
        <span>{value || "Tags"}</span>
        {count !== undefined && <small>{count}</small>}
        <ChevronDown aria-hidden="true" size={13} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner
          align="start"
          sideOffset={5}
          collisionPadding={8}
          className="context-menu-positioner"
        >
          <Menu.Popup className="context-menu backlog-options" aria-label={label}>
            <Menu.RadioGroup value={value} onValueChange={choose}>
              {options.map((option) => (
                <Menu.RadioItem key={option} value={option} closeOnClick>
                  {option || "All tags"}
                  <Menu.RadioItemIndicator className="menu-end">
                    <Check aria-hidden="true" />
                  </Menu.RadioItemIndicator>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function BacklogCapture({ added }: { added: () => void }) {
  const [title, setTitle] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (input.current?.closest("[inert]")) return;
    if (window.matchMedia("(pointer: coarse)").matches)
      input.current?.scrollIntoView({ block: "nearest" });
    else input.current?.focus();
  }, []);
  const add = useMutation({
    mutationFn: async (text: string) => {
      await api.POST("/api/tasks", {
        body: {
          title: text,
          backlog: true,
          titleContext: { timeZone: localZone(), referenceDate: dayKey(new Date()) },
        },
      });
    },
    onSuccess: async (_, submitted) => {
      setTitle((current) => (current.trim() === submitted ? "" : current));
      added();
      input.current?.focus();
      await queryClient.invalidateQueries({ queryKey: ["planner", "tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["planner", "priorities"] });
    },
  });
  return (
    <>
      <form
        className="backlog-capture"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim() && !add.isPending) add.mutate(title.trim());
        }}
      >
        <Plus size={17} aria-hidden="true" />
        <input
          ref={input}
          aria-label="Capture backlog task"
          placeholder="Add a task for later…"
          maxLength={240}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <Button
          type="submit"
          size="xs"
          variant={title.trim() ? "default" : "ghost"}
          aria-label="Add task"
          disabled={!title.trim() || add.isPending}
        >
          {add.isPending ? "Adding…" : "Add"} <CornerDownLeft aria-hidden="true" />
        </Button>
      </form>
      {add.error && <p role="alert">{add.error.message}</p>}
    </>
  );
}

function BacklogRow({
  task,
  busy,
  update,
  inspect,
  selected,
  toggle,
  blocked,
}: Omit<Props, "plan" | "date"> & {
  task: Task;
  selected: boolean;
  toggle: () => void;
  blocked: boolean;
}) {
  const meta = [
    task.status === "planned" && blocked && "Blocked",
    task.durationMinutes && task.durationMinutes + " min",
    dueLabel(task),
    task.status === "cancelled" && "Cancelled",
    ...(task.tags ?? []).map((label) => "#" + label),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <TaskMenu task={task} inspect={() => inspect(task)} update={update} busy={busy}>
      <li className="backlog-row" data-selected={selected || undefined}>
        {task.kind === "task" ? (
          <TaskCheckbox task={task} update={update} busy={busy} />
        ) : (
          <CalendarDays size={15} aria-label="Event" />
        )}
        <button type="button" className="backlog-title" onClick={() => inspect(task)}>
          <span>{task.title}</span>
          {meta && <small>{meta}</small>}
        </button>
        {task.status === "planned" && task.kind === "task" && (
          <Button
            variant="ghost"
            size="icon"
            title="Select for scheduling"
            aria-label={"Select " + task.title}
            aria-pressed={selected}
            onClick={toggle}
          >
            <ListChecks aria-hidden="true" />
          </Button>
        )}
      </li>
    </TaskMenu>
  );
}

function ScheduleSelected({
  chosen,
  date,
  clear,
}: {
  chosen: Task[];
  date: string;
  clear: () => void;
}) {
  const [chosenDate, setTarget] = useState<string>();
  const target = chosenDate ?? date;
  const move = useMutation({
    mutationFn: async () => {
      await api.POST("/api/planning/assign-day", {
        body: {
          date: target,
          timeZone: localZone(),
          items: chosen.map(({ id, revision }) => ({ id, revision })),
        },
      });
      await queryClient.invalidateQueries({ queryKey: ["planner"] });
    },
    onSuccess: clear,
  });
  return (
    <div className="backlog-schedule">
      <PlannerDatePicker label="Schedule for" value={target} onChange={setTarget} />
      <Button
        variant="default"
        disabled={!target || move.isPending || chosen.length > 200}
        onClick={() => move.mutate()}
      >
        Move {chosen.length}
      </Button>
      <FindTime date={target || date} taskIds={chosen.map((t) => t.id)} />
      <Button variant="ghost" onClick={clear}>
        Clear
      </Button>
      {move.error && <p role="alert">{move.error.message}</p>}
      {chosen.length > 200 && <p role="alert">Choose up to 200 tasks at a time.</p>}
    </div>
  );
}

const pageSize = 40;
export function Backlog({ plan, date, inspect, update, busy }: Props) {
  const [view, setView] = useState<TaskView>("Backlog");
  const [selectedIds, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [search, setSearch] = useState("");
  const [tag, setTag] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const deferred = useDeferredValue(search);
  const { work, tags, blocked } = useMemo(
    () => backlogItems(plan, view, deferred, tag),
    [plan, view, deferred, tag],
  );
  function toggle(id: string) {
    setSelected((ids) => {
      const next = new Set(ids);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const chosen = work.filter((t) => t.status === "planned" && selectedIds.has(t.id));
  function reset() {
    setSelected(new Set());
    setLimit(pageSize);
  }
  function clear() {
    setSearch("");
    setTag("");
    setView("Backlog");
    reset();
  }
  return (
    <section id="week-backlog-content" className="backlog-panel" aria-label="Week backlog">
      <BacklogCapture added={clear} />
      <div className="backlog-toolbar">
        <FilterMenu
          label="Task view"
          value={view}
          options={taskViews}
          count={work.length}
          choose={(v) => {
            setView(v as TaskView);
            reset();
          }}
        />
        {(tag || tags.length > 0) && (
          <FilterMenu
            label="Filter by tag"
            value={tag}
            options={["", ...tags]}
            choose={(value) => {
              setTag(value);
              reset();
            }}
          />
        )}
        <div className="backlog-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            aria-label="Filter tasks"
            placeholder="Filter tasks"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              reset();
            }}
          />
          {search && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="Clear search"
              onClick={() => setSearch("")}
            >
              <X />
            </Button>
          )}
        </div>
      </div>
      {chosen.length > 0 && (
        <ScheduleSelected key={date} date={date} chosen={chosen} clear={reset} />
      )}
      {work.length ? (
        <ul className="backlog-items">
          {work.slice(0, limit).map((task) => (
            <BacklogRow
              key={task.id}
              task={task}
              inspect={inspect}
              busy={busy}
              update={update}
              blocked={blocked.has(task.id)}
              selected={selectedIds.has(task.id)}
              toggle={() => toggle(task.id)}
            />
          ))}
        </ul>
      ) : (
        <div className="backlog-empty">
          <Inbox size={17} aria-hidden="true" />
          {search || tag
            ? "No matching items"
            : view === "Backlog"
              ? "No tasks saved for later"
              : "No items in this view"}
          {(search || tag || view !== "Backlog") && (
            <Button variant="ghost" onClick={clear}>
              Reset filters
            </Button>
          )}
        </div>
      )}
      {work.length > limit && (
        <Button variant="ghost" onClick={() => setLimit(limit + pageSize)}>
          Show {Math.min(pageSize, work.length - limit)} more
        </Button>
      )}
    </section>
  );
}
