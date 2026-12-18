import { useOptimistic, useTransition } from "react";
import { taskStatus, type Task } from "@2do/api/plan";
import { statusIcons, statusLabels } from "./task-status.ts";
import type { Mutate } from "./use-plan.ts";

export function TaskStatusPicker({
  task,
  update,
  busy,
}: {
  task: Task;
  update: Mutate["updateTask"];
  busy: boolean;
}) {
  const [saving, startSaving] = useTransition();
  const [shown, setShown] = useOptimistic(task.status);
  if (task.kind !== "task") return null;
  const Icon = statusIcons[shown];
  return (
    <span className="task-status-picker" data-status={shown}>
      <Icon size={14} aria-hidden="true" />
      <select
        aria-label={`Status for ${task.title}`}
        title={`${statusLabels[shown]} · Change task status`}
        value={shown}
        aria-busy={saving || undefined}
        disabled={busy || saving}
        onChange={(event) => {
          const status = taskStatus.parse(event.target.value);
          if (busy || saving || status === task.status) return;
          startSaving(async () => {
            setShown(status);
            await update(task.id, { revision: task.revision, status });
          });
        }}
      >
        {taskStatus.options.map((status) => (
          <option key={status} value={status}>
            {statusLabels[status]}
          </option>
        ))}
      </select>
    </span>
  );
}

export function TaskCheckbox({
  task,
  update,
  busy,
  onResult,
}: {
  task: Task;
  update: Mutate["updateTask"];
  busy: boolean;
  onResult?: (saved: boolean) => void;
}) {
  const [checked, setChecked] = useOptimistic(task.completed);
  const [saving, startSaving] = useTransition();
  if (task.kind !== "task") return null;
  return (
    <input
      type="checkbox"
      className="task-checkbox"
      checked={checked}
      disabled={busy || saving}
      aria-label={`Mark ${task.title} ${task.completed ? "incomplete" : "complete"}`}
      onChange={() =>
        startSaving(async () => {
          setChecked(!task.completed);
          const saved = await update(task.id, {
            revision: task.revision,
            completed: !task.completed,
          });
          onResult?.(saved);
        })
      }
    />
  );
}
