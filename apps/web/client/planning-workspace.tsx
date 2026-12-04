import { useState } from "react";
import { api, queryClient } from "./query.ts";
import { useMutation } from "@tanstack/react-query";
import type { Plan, Task } from "@2do/api/plan";
import { prerequisitePending, dayKey, offsetDay } from "./calendar.ts";

import { FindTime } from "./find-time.tsx";
import "./planning.css";

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const dateTime = (at: string) =>
  new Date(at).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
export function Backlog({
  plan,
  inspect,
  date,
}: {
  plan: Plan;
  inspect: (t: Task) => void;
  date: string;
}) {
  const [title, setTitle] = useState(""),
    [view, setView] = useState("Backlog"),
    [selected, setSelected] = useState<string[]>([]);
  const [targetDay, setTarget] = useState<string>(),
    [search, setSearch] = useState("");
  const target = targetDay ?? date;
  const now = Date.now(),
    byId = new Map(plan.tasks.map((t) => [t.id, t]));
  const blocked = new Set(
    plan.edges
      .filter((e) => {
        const t = byId.get(e.from);
        return t && prerequisitePending(t);
      })
      .map((e) => e.to),
  );
  const selectedIds = new Set(selected);
  const work = plan.tasks
    .filter(
      (t) =>
        t.kind === "task" && !t.completed && t.title.toLowerCase().includes(search.toLowerCase()),
    )
    .filter((t) => {
      if (view === "Backlog") return !t.schedule && !t.currentDay && !t.workSessions?.length;
      if (view === "Overdue")
        return t.due?.type === "time"
          ? Date.parse(t.due.at) < now
          : t.due?.date && t.due.date < dayKey(new Date());
      if (view === "Blocked") return blocked.has(t.id);
      if (view === "Due this week") {
        const due =
          t.due?.type === "day" ? t.due.date : t.due ? dayKey(new Date(t.due.at)) : undefined;
        return due && due >= dayKey(new Date()) && due < dayKey(offsetDay(new Date(), 7));
      }
      return (
        !blocked.has(t.id) &&
        (!t.currentDay || t.currentDay <= dayKey(new Date())) &&
        (!t.schedule || t.schedule.type === "day" || Date.parse(t.schedule.start) <= now)
      );
    });
  const chosen = work.filter((t) => selectedIds.has(t.id));
  const add = useMutation({
    mutationFn: async () => {
      await api.POST("/api/tasks", {
        body: {
          title,
          backlog: true,
          titleContext: { timeZone: zone(), referenceDate: dayKey(new Date()) },
        },
      });
      await queryClient.invalidateQueries({ queryKey: ["planner"] });
      setTitle("");
    },
  });
  const move = useMutation({
    mutationFn: async () => {
      await api.POST("/api/planning/assign-day", {
        body: {
          date: target,
          timeZone: zone(),
          items: chosen.map(({ id, revision }) => ({ id, revision })),
        },
      });
      await queryClient.invalidateQueries({ queryKey: ["planner"] });
      setSelected([]);
    },
  });
  return (
    <section id="week-backlog-content" className="backlog-panel" aria-label="Week backlog">
      <form
        className="quick-add"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <input
          aria-label="Capture backlog task"
          placeholder="Add a task for later…"
          value={title}
          maxLength={240}
          onChange={(e) => setTitle(e.target.value)}
        />
        <button type="submit" disabled={add.isPending || !title.trim()}>
          Add task
        </button>
      </form>
      <nav className="planning-tabs" aria-label="Task views">
        {["Backlog", "Ready now", "Blocked", "Overdue", "Due this week"].map((v) => (
          <button
            key={v}
            aria-pressed={v === view}
            onClick={() => {
              setView(v);
              setSelected([]);
            }}
          >
            {v}
          </button>
        ))}
      </nav>
      <input
        type="search"
        aria-label="Filter tasks"
        placeholder="Filter tasks…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {chosen.length > 0 && (
        <div className="planning-form">
          <label>
            Schedule selected
            <input type="date" value={target} onChange={(e) => setTarget(e.target.value)} />
          </label>
          <button disabled={!target || move.isPending} onClick={() => move.mutate()}>
            Move {chosen.length} to day
          </button>
        </div>
      )}
      {work.length ? (
        <ul className="planning-list">
          {work.map((t) => (
            <li key={t.id}>
              <label>
                <input
                  type="checkbox"
                  aria-label={"Select " + t.title}
                  checked={selectedIds.has(t.id)}
                  onChange={(e) =>
                    setSelected((s) =>
                      e.target.checked ? [...s, t.id] : s.filter((id) => id !== t.id),
                    )
                  }
                />
              </label>
              <button className="plain" onClick={() => inspect(t)}>
                {t.title}
              </button>
              <small>
                {t.durationMinutes && t.durationMinutes + " min"}{" "}
                {t.due && "Due " + (t.due.type === "day" ? t.due.date : dateTime(t.due.at))}
              </small>
            </li>
          ))}
        </ul>
      ) : (
        <p>No tasks in this view.</p>
      )}
      {chosen.length > 0 && <FindTime date={date} taskIds={chosen.map((t) => t.id)} />}
      {(add.error || move.error) && <p role="alert">{(add.error || move.error)?.message}</p>}
    </section>
  );
}
