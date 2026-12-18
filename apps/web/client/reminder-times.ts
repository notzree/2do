import {
  fromAbsolute,
  parseDateTime,
  toCalendarDate,
  toCalendarDateTime,
} from "@internationalized/date";
import type { Task } from "@2do/api/plan";
import { previewReminder, type ReminderClock, type ReminderSettings } from "@2do/api/reminders";
import { shortTime } from "./reminder-display.ts";

export type ItemAlert = NonNullable<Task["reminder"]>;
export type Anchor = ItemAlert["anchor"];

export const calendarClock: ReminderClock = {
  local(at, zone) {
    const local = fromAbsolute(at, zone);
    return {
      day: toCalendarDate(local).toString(),
      time: toCalendarDateTime(local).toString().slice(11, 16),
    };
  },
  instant(day, time, zone, days = 0, resolution = "compatible") {
    return +parseDateTime(day + "T" + time)
      .add({ days })
      .toDate(zone, resolution);
  },
};

export function relativeChoices(task: Task): Anchor[] {
  const options: Anchor[] = [];
  if (task.schedule || task.workSessions?.length) options.push("start");
  if (task.due) options.push("due");
  options.push("at");
  return options;
}

export function initialAnchor(task: Task, saved?: ItemAlert): Anchor {
  const available = relativeChoices(task);
  if (saved && available.includes(saved.anchor)) return saved.anchor;
  return task.due ? "due" : available[0];
}

// A new reminder must resolve to exactly one future instant on the current device.
// Date's normalizing parser otherwise changes a spring-forward gap without asking.
export function localAlert(
  value: string,
  zone: string,
  now: number,
): { reminder?: ItemAlert; error?: string } {
  if (!value) return {};
  try {
    const date = parseDateTime(value).toDate(zone, "reject");
    if (+date <= now) return { error: "Choose a future time." };
    return { reminder: { anchor: "at", at: date.toISOString() } };
  } catch {
    return { error: "This time is missing or occurs twice. Choose another time." };
  }
}

export function minutesAlert(
  anchor: "start" | "due",
  value: string,
): { reminder?: ItemAlert; error?: string } {
  if (!value) return {};
  const minutes = Number(value);
  return Number.isInteger(minutes) && minutes >= 0 && minutes <= 43200
    ? { reminder: { anchor, minutes } }
    : { error: "Use 0 to 43,200 whole minutes." };
}

export function fixedPresets(now: number, zone: string) {
  const tomorrow = toCalendarDate(fromAbsolute(now, zone)).add({ days: 1 });
  const morning = parseDateTime(tomorrow.toString() + "T09:00").toDate(zone);
  return [
    { label: "In 15 minutes", at: now + 15 * 60_000 },
    { label: "In 1 hour", at: now + 60 * 60_000 },
    { label: "Tomorrow at 9", at: +morning },
  ].map(({ label, at }) => ({
    label,
    reminder: { anchor: "at" as const, at: new Date(at).toISOString() },
  }));
}

export function deliveryPreview(
  task: Task,
  reminder: ItemAlert,
  settings: ReminderSettings,
  now: number,
) {
  // Preview the intended time even if the planner is paused. The dialog displays
  // the pause separately and links directly to notification preferences.
  const preview = previewReminder(
    task,
    reminder,
    { ...settings, paused: false },
    calendarClock,
    now,
  );
  const time = preview.at === null ? "" : preview.at === now ? "Now" : shortTime(preview.at);
  return {
    canSave: preview.at !== null,
    text: [time, preview.note].filter(Boolean).join(" · "),
  };
}
