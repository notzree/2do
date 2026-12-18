import type { Task } from "./plan.ts";
import type { ReminderSettings } from "./reminders.ts";

type Reminder = NonNullable<Task["reminder"]>;

// Use the scheduler's Temporal implementation in Workers and the existing
// calendar library in the browser. Neither side assumes a 24-hour civil day.
export interface ReminderClock {
  local(at: number, zone: string): { day: string; time: string };
  instant(
    day: string,
    time: string,
    zone: string,
    days?: number,
    resolution?: "compatible" | "later",
  ): number;
}

export const reminderGrace = 60 * 60_000;

export function afterQuietHours(at: number, settings: ReminderSettings, clock: ReminderClock) {
  const { quietStart: start, quietEnd: end, timeZone } = settings;
  if (!start || !end) return at;
  const { day, time } = clock.local(at, timeZone);
  const quiet = start < end ? time >= start && time < end : time >= start || time < end;
  if (!quiet) return at;
  const days = start > end && time >= start ? 1 : 0;
  const first = clock.instant(day, end, timeZone, days);
  // During the second copy of a folded clock hour, use the future boundary.
  return first > at ? first : clock.instant(day, end, timeZone, days, "later");
}

export function relativeAnchor(
  task: Task,
  anchor: "start" | "due",
  settings: ReminderSettings,
  clock: ReminderClock,
) {
  const dayTime = (day: string) => clock.instant(day, settings.dayTime, settings.timeZone);
  if (anchor === "start") {
    if (task.workSessions?.length)
      return Math.min(...task.workSessions.map((session) => Date.parse(session.start)));
    if (task.schedule?.type === "day") return dayTime(task.schedule.date);
    return task.schedule ? Date.parse(task.schedule.start) : null;
  }
  if (!task.due) return null;
  return task.due.type === "time" ? Date.parse(task.due.at) : dayTime(task.due.date);
}

export function previewReminder(
  task: Task,
  reminder: Reminder,
  settings: ReminderSettings,
  clock: ReminderClock,
  now: number,
) {
  const timeZone = settings.timeZone;
  const none = (note: string) => ({ at: null, timeZone, note });
  if (task.status === "cancelled") return none("This task is cancelled.");
  if (task.completed) return none("This task is complete.");
  if (settings.paused) return none("Reminders are paused.");
  const at =
    reminder.anchor === "at"
      ? Date.parse(reminder.at)
      : relativeAnchor(task, reminder.anchor, settings, clock);
  if (at === null)
    return none(
      reminder.anchor === "due" ? "Waiting for a deadline." : "Waiting for a start time.",
    );
  const lead = reminder.anchor === "at" ? 0 : reminder.minutes * 60_000;
  const requested = at - lead;
  const earliest = Math.max(now, requested);
  const when = afterQuietHours(earliest, settings, clock);
  if (when > at + (lead ? 0 : reminderGrace))
    return none(
      requested < now ? "This reminder time has passed." : "Quiet hours cover this occurrence.",
    );
  return { at: when, timeZone, note: when > earliest ? "After quiet hours." : null };
}
