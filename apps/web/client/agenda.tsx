import { TaskCheckbox } from "./task-status-picker.tsx";
import { TaskMenu } from "./task-menu.tsx";
import { Subtasks } from "./subtasks.tsx";
import { prerequisitePending } from "./calendar.ts";
import { useRef, useState, type FormEvent } from "react";
import type { Plan, Task } from "@2do/api/plan";
import { dayKey, formatDate, onDay, timeRange, dueLabel, scheduledOnDay } from "./calendar.ts";
import type { Mutate } from "./use-plan.ts";
import { TaskTitle } from "./task-title.tsx";
import { TaskHints } from "./task-hints.tsx";

export type ListActions = {
  plan: Plan;
  busy: boolean;
  mutate: Mutate;
  open: (task: Task, graph?: boolean) => void;
};

// Each date/section is a projection. A child whose parent is elsewhere stays visible.
export function TaskList({
  tasks,
  day,
  plan,
  busy,
  mutate,
  open,
  embeddedParent,
}: ListActions & { tasks: Task[]; day?: Date; embeddedParent?: string }) {
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const ids = new Set(tasks.map((t) => t.id));
  const children = new Map<string | null, Task[]>();
  for (const task of tasks) {
    const parent = task.parentId && ids.has(task.parentId) ? task.parentId : null;
    const siblings = children.get(parent) ?? [];
    siblings.push(task);
    children.set(parent, siblings);
  }
  for (const siblings of children.values())
    siblings.sort((a, b) => (a.siblingOrder ?? Infinity) - (b.siblingOrder ?? Infinity));
  function fold(id: string) {
    setFolded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  function branch(parent: string | null) {
    return (
      <ul className="outline">
        {children.get(parent)?.map((task) => {
          const group = children.get(task.id);
          const allChildren = plan.tasks.filter((t) => t.parentId === task.id);
          const waiting = plan.edges
            .filter((e) => e.to === task.id)
            .flatMap((e) => {
              const pre = plan.tasks.find((t) => t.id === e.from);
              return pre && prerequisitePending(pre) ? [pre] : [];
            });
          const context =
            task.parentId && task.parentId !== embeddedParent && !ids.has(task.parentId)
              ? plan.tasks.find((t) => t.id === task.parentId)?.title
              : "";
          const meta = [
            (!day || scheduledOnDay(task, day)) && timeRange(task),
            dueLabel(task),
            task.durationMinutes && task.durationMinutes + " min",
            context && "In " + context,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={task.id}>
              <TaskMenu
                task={task}
                inspect={() => open(task)}
                update={mutate.updateTask}
                busy={busy}
              >
                <div className={"task-row" + (task.completed ? " completed" : "")}>
                  {group ? (
                    <button
                      className="fold"
                      aria-expanded={!folded.has(task.id)}
                      aria-label={`Toggle subtasks of ${task.title}`}
                      onClick={() => fold(task.id)}
                    >
                      {folded.has(task.id) ? "▸" : "▾"}
                    </button>
                  ) : (
                    <span className="fold-space" />
                  )}
                  <TaskCheckbox task={task} busy={busy} update={mutate.updateTask} />
                  <div className="task-copy">
                    <TaskHints
                      task={task}
                      update={mutate.updateTask}
                      busy={busy}
                      subtasks={allChildren}
                      checklist={
                        task.kind === "task" && (
                          <Subtasks
                            parent={task}
                            mutate={mutate}
                            busy={busy}
                            tasks={allChildren.filter(
                              (child) => !ids.has(child.id) || folded.has(task.id),
                            )}
                            inspect={open}
                          />
                        )
                      }
                      inspect={() => open(task)}
                      meta={meta}
                      title={
                        <TaskTitle className="task-title" task={task} update={mutate.updateTask} />
                      }
                    />
                    {task.status === "planned" && waiting.length > 0 && (
                      <button className="waiting" onClick={() => open(task, true)}>
                        Waiting on {waiting[0].title}
                        {waiting.length > 1 && ` +${waiting.length - 1}`}
                      </button>
                    )}
                  </div>
                </div>
              </TaskMenu>
              {group && !folded.has(task.id) && branch(task.id)}
            </li>
          );
        })}
      </ul>
    );
  }
  return branch(null);
}

export function Agenda({
  day,
  compact,
  ...actions
}: ListActions & { day: Date; compact?: boolean }) {
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const quickAdd = useRef<HTMLInputElement>(null);
  const tasks = actions.plan.tasks.filter((t) => onDay(t, day));
  const fixed = tasks
    .filter((t) => t.status === "planned" && t.schedule?.type === "fixed" && scheduledOnDay(t, day))
    .sort(
      (a, b) =>
        Date.parse((a.schedule as { start: string }).start) -
        Date.parse((b.schedule as { start: string }).start),
    );
  const anytime = tasks.filter(
    (t) => t.status === "planned" && (t.schedule?.type !== "fixed" || !scheduledOnDay(t, day)),
  );
  const cancelled = tasks.filter((t) => t.status === "cancelled");
  const done = tasks.filter((t) => t.completed);
  async function add(event: FormEvent) {
    event.preventDefault();
    if (
      title.trim() &&
      (await actions.mutate.createTask({
        title,
        titleContext: {
          defaultDate: dayKey(day),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      }))
    )
      setTitle((current) => (current === title ? "" : current));
  }
  return (
    <section className={"agenda" + (compact ? " compact" : "")} data-day={dayKey(day)}>
      {compact && (
        <div className="section-head">
          <h2>{formatDate(day, { weekday: "short", month: "short", day: "numeric" })}</h2>
          <button
            className="plain"
            data-add-day
            onClick={() => {
              setAdding(true);
              requestAnimationFrame(() => quickAdd.current?.focus());
            }}
          >
            + Add task
          </button>
        </div>
      )}
      {(!compact || adding) && (
        <form className="quick-add" onSubmit={add}>
          <span aria-hidden="true">＋</span>
          <input
            data-quick-add
            aria-label="New task title"
            placeholder="Add a task…"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={240}
            ref={quickAdd}
          />
          <button type="submit" disabled={actions.busy || !title.trim()}>
            Add
          </button>
        </form>
      )}
      {fixed.length > 0 && (
        <>
          <h3>Scheduled</h3>
          <TaskList day={day} tasks={fixed} {...actions} />
        </>
      )}
      {anytime.length > 0 && (
        <>
          <h3>Anytime</h3>
          <TaskList day={day} tasks={anytime} {...actions} />
        </>
      )}
      {!tasks.length && (
        <p className="muted">{compact ? "No tasks" : "Nothing scheduled for this day."}</p>
      )}
      {cancelled.length > 0 && (
        <details>
          <summary>Cancelled · {cancelled.length}</summary>
          <TaskList day={day} tasks={cancelled} {...actions} />
        </details>
      )}
      {done.length > 0 && (
        <details>
          <summary>Completed · {done.length}</summary>
          <TaskList day={day} tasks={done} {...actions} />
        </details>
      )}
    </section>
  );
}
