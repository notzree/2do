import { useState, type DragEvent } from "react";
import type { Plan, Task } from "@2do/api/plan";
import { planQuery, type Mutate } from "./use-plan.ts";
import { useQuery } from "@tanstack/react-query";
import { dayKey, offsetDay } from "./calendar.ts";
type Block = { task: Task; index?: number; start: number; end: number };
export function Workday({
  plan: visible,
  mutate,
  day,
  inspect,
}: {
  plan: Plan;
  mutate: Mutate;
  day: string;
  inspect: (t: Task) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const all = useQuery({ ...planQuery, enabled: expanded });
  const plan = all.data && all.data.revision >= visible.revision ? all.data : visible;
  const [selected, setSelected] = useState(""),
    [message, setMessage] = useState("");
  const date = new Date(day + "T00:00:00"),
    start = date.getTime(),
    end = offsetDay(date, 1).getTime();
  const candidates = plan.tasks.filter(
    (t) => t.kind === "task" && t.status === "planned" && t.schedule?.type !== "fixed",
  );
  const blocks: Block[] = plan.tasks
    .flatMap((task) => {
      const entries: Block[] = (task.workSessions ?? []).map((b, index) => ({
        task,
        index,
        start: Date.parse(b.start),
        end: Date.parse(b.end),
      }));
      if (task.schedule?.type === "fixed")
        entries.push({
          task,
          start: Date.parse(task.schedule.start),
          end: Date.parse(task.schedule.end),
        });
      return entries;
    })
    .filter((b) => b.start < end && b.end > start)
    .sort((a, b) => a.start - b.start);
  const fixedAllDay = plan.tasks.filter(
    (t) =>
      t.kind === "event" &&
      t.schedule?.type === "day" &&
      t.schedule.date <= day &&
      (t.schedule.endDateExclusive ??
        dayKey(offsetDay(new Date(t.schedule.date + "T00:00:00"), 1))) > day,
  );
  const hours = Array.from({ length: 24 }, (_, i) => i);
  async function place(id: string, hour: number, index?: number) {
    const task = candidates.find((t) => t.id === id);
    if (!task) return;
    const old = typeof index === "number" ? task.workSessions?.[index] : undefined;
    const at = new Date(date);
    at.setHours(hour);
    const length = old
      ? Date.parse(old.end) - Date.parse(old.start)
      : (task.durationMinutes ?? 30) * 60000;
    const session = {
      type: "fixed" as const,
      start: at.toISOString(),
      end: new Date(+at + length).toISOString(),
      pinned: true,
    };
    const updated = [...(task.workSessions ?? [])];
    if (old && index !== undefined) updated[index] = session;
    else updated.push(session);
    if (
      fixedAllDay.some((t) => t.meeting?.busy !== false) ||
      blocks.some(
        (b) =>
          !(b.task.id === id && b.index === index && old) &&
          b.task.meeting?.busy !== false &&
          b.start < +at + length &&
          b.end > +at,
      )
    ) {
      setMessage("That time overlaps another commitment.");
      return;
    }
    const saved = await mutate.updateTask(id, { revision: task.revision, workSessions: updated });
    setMessage(
      saved ? "Work session pinned." : "The task changed. Check its details and try again.",
    );
  }
  function drop(e: DragEvent, hour: number) {
    e.preventDefault();
    const value = e.dataTransfer.getData("application/x-twodo-session");
    const [id, i] = value.split("/");
    if (id) void place(id, hour, i === undefined ? undefined : Number(i));
  }
  return (
    <details className="workday" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Day timeline</summary>
      {all.isError && <p role="alert">Couldn’t load all tasks. <button type="button" onClick={() => void all.refetch()}>Retry</button></p>}
      <label>
        Task to place
        <select value={selected} onChange={(e) => setSelected(e.target.value)}>
          <option value="">Choose a task</option>
          {candidates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      </label>
      {fixedAllDay.map((t) => (
        <button key={t.id} onClick={() => inspect(t)}>
          {t.title} · all day
        </button>
      ))}
      <div className="workday-grid">
        {hours.map((hour) => {
          const at = new Date(date);
          at.setHours(hour);
          const rows = blocks.filter(
            (b) => Math.max(b.start, start) >= +at && Math.max(b.start, start) < +at + 3600000,
          );
          return (
            <div
              key={hour}
              className="workday-hour"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => drop(e, hour)}
            >
              <button
                type="button"
                className="plain"
                disabled={!selected}
                aria-label={"Place selected task at " + hour + ":00"}
                onClick={() => void place(selected, hour)}
              >
                {at.toLocaleTimeString(undefined, { hour: "numeric" })}
              </button>
              {rows.map((b) => (
                <button
                  key={b.task.id + "/" + b.start}
                  draggable={b.index !== undefined}
                  onDragStart={(e) =>
                    e.dataTransfer.setData("application/x-twodo-session", b.task.id + "/" + b.index)
                  }
                  onClick={() => inspect(b.task)}
                >
                  {new Date(b.start).toLocaleTimeString(undefined, {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                  –
                  {new Date(b.end).toLocaleTimeString(undefined, {
                    hour: "numeric",
                    minute: "2-digit",
                  })}{" "}
                  · {b.task.title}
                </button>
              ))}
            </div>
          );
        })}
      </div>
      {message && <p role="status">{message}</p>}
    </details>
  );
}
