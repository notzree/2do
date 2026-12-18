import type { PatchTask, Task } from "@2do/api/plan";
import type { ReminderInput, ReminderRule } from "@2do/api/reminders";
import type { ItemAlert } from "./reminder-times.ts";

export type ReminderChoice =
  | { kind: "item"; reminder: ItemAlert | null | "inherit" }
  | { kind: "extra"; reminder: ItemAlert }
  | { kind: "toggle"; rule: ReminderRule };

type Write =
  | { target: "task"; id: string; body: PatchTask }
  | { target: "rule"; id: string; body: ReminderInput };

// "Add another" is the only way the picker can create a second alert.
// The caller retains extraId across retries of the same submission.
export function prepareReminderChange(
  task: Task,
  choice: ReminderChoice,
  extraId: string,
  now: number,
): Write {
  if (task.status !== "planned") throw new Error("Reopen this task to set a reminder.");
  if (choice.kind === "toggle") {
    const { id, trigger, title, enabled, taskId, managed } = choice.rule;
    if (managed || taskId !== task.id || (trigger.kind !== "at" && trigger.kind !== "before"))
      throw new Error("Choose a separate alert for this item.");
    return { target: "rule", id, body: { title, trigger, enabled: !enabled, taskId } };
  }
  const reminder = choice.reminder;
  if (
    reminder &&
    reminder !== "inherit" &&
    reminder.anchor === "at" &&
    !(Date.parse(reminder.at) > now)
  )
    throw new Error("Choose a future time.");
  if (choice.kind === "extra") {
    const r = choice.reminder;
    return {
      target: "rule",
      id: extraId,
      body: {
        title: task.title,
        taskId: task.id,
        enabled: true,
        trigger: r.anchor === "at" ? { kind: "at", at: r.at } : { kind: "before", ...r },
      },
    };
  }
  return {
    target: "task",
    id: task.id,
    body: {
      revision: task.revision,
      ...(reminder === "inherit" ? { inheritReminder: true } : { reminder }),
    },
  };
}
