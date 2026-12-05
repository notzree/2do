import { useState } from "react";
import { CornerDownRight, Plus } from "lucide-react";
import type { Task } from "@2do/api/plan";
import type { Mutate } from "./use-plan.ts";
import { dayKey } from "./calendar.ts";

export function Subtasks({
  parent,
  tasks,
  mutate,
  busy,
  inspect,
}: {
  parent: Task;
  tasks: Task[];
  mutate: Pick<Mutate, "createTask" | "updateTask">;
  busy: boolean;
  inspect: (task: Task) => void;
}) {
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const sorted = tasks.toSorted(
    (a, b) => (a.siblingOrder ?? Infinity) - (b.siblingOrder ?? Infinity),
  );
  return (
    <section className="subtask-checklist" aria-label={"Subtasks of " + parent.title}>
      <h4>
        <CornerDownRight size={14} aria-hidden="true" /> Subtasks
      </h4>
      {sorted.map((child) => (
        <div className="subtask-line" key={child.id}>
          <input
            type="checkbox"
            checked={child.completed}
            disabled={busy}
            aria-label={`Mark ${child.title} ${child.completed ? "incomplete" : "complete"}`}
            onChange={async () => {
              const ok = await mutate.updateTask(child.id, {
                revision: child.revision,
                completed: !child.completed,
              });
              setError(ok ? "" : "Couldn’t update this subtask. Try again.");
            }}
          />
          <button
            type="button"
            className={child.completed ? "plain done" : "plain"}
            onClick={() => inspect(child)}
          >
            {child.title}
          </button>
        </div>
      ))}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!title.trim() || busy) return;
          const date =
            parent.currentDay ??
            (parent.schedule?.type === "day"
              ? parent.schedule.date
              : parent.schedule
                ? dayKey(new Date(parent.schedule.start))
                : undefined);
          const ok = await mutate.createTask({
            title: title.trim(),
            parentId: parent.id,
            titleContext: {
              defaultDate: date,
              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            },
          });
          if (ok) setTitle((current) => (current === title ? "" : current));
          setError(ok ? "" : "Couldn’t add this subtask. Your entry is still here.");
        }}
      >
        <input
          aria-label="Subtask title"
          placeholder="Add a subtask…"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={240}
          required
        />
        <button type="submit" disabled={busy || !title.trim()}>
          <Plus size={14} aria-hidden="true" /> Add subtask
        </button>
      </form>
      {error && <small role="alert">{error}</small>}
    </section>
  );
}
