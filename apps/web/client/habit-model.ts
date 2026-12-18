import {
  firstHabitDay,
  type Habit,
  type HabitDraft,
  type HabitOccurrence,
  type HabitPreview,
} from "@2do/api/planning";
import { dayKey, offsetDay } from "./calendar.ts";

export const weekdays = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
export const workdays = [1, 2, 3, 4, 5];
export const dailyDays = [...workdays, 6, 7];
export type Frequency = HabitDraft["recurrence"]["frequency"];
export const frequencyUnits = { daily: "day", weekly: "week", monthly: "month", yearly: "year" };

const dayValue = (date: string) => new Date(date + "T12:00:00");
const dayFormatter = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const weekdayFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});
const clockFormatter = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
export const shortDay = (date: string) => dayFormatter.format(dayValue(date));
export const labeledDay = (date: string) => weekdayFormatter.format(dayValue(date));
export const shiftDay = (date: string, delta: number) => dayKey(offsetDay(dayValue(date), delta));
export const clockLabel = (time: string) => clockFormatter.format(new Date("2000-01-01T" + time));

export function scheduleLabel({ frequency, interval, weekdays: days }: Habit["recurrence"]) {
  const unit = frequencyUnits[frequency];
  const frequencyText = interval === 1 ? "Every " + unit : "Every " + interval + " " + unit + "s";
  if (frequency !== "weekly" || !days?.length) return frequencyText;
  const sorted = [...days].sort((a, b) => a - b);
  if (interval === 1 && sorted.join() === workdays.join()) return "Weekdays";
  if (interval === 1 && sorted.join() === "6,7") return "Weekends";
  if (interval === 1 && sorted.length === 7) return "Every day";
  const labels = sorted.map((d) => weekdays[d - 1].slice(0, 3)).join(", ");
  return interval === 1 ? labels : frequencyText + " · " + labels;
}

export function selectedDays(rule: Habit["recurrence"], start: string) {
  if (rule.frequency === "daily" && rule.interval === 1) return dailyDays;
  if (rule.frequency !== "weekly") return [];
  return rule.weekdays ?? [dayValue(start).getDay() || 7];
}

export function chooseDays(rule: Habit["recurrence"], days: number[]): Habit["recurrence"] {
  const interval = rule.frequency === "weekly" ? rule.interval : 1;
  if (days.length === 7 && interval === 1)
    return { frequency: "daily", interval, timeZone: rule.timeZone, until: rule.until };
  return { ...rule, frequency: "weekly", interval, weekdays: [...days].sort((a, b) => a - b) };
}

export function firstOccurrence(draft: HabitDraft) {
  if (!draft.start || draft.recurrence.weekdays?.length === 0) return null;
  return firstHabitDay(draft.start, draft.recurrence);
}

export function ended(habit: Habit, date: string) {
  return !!(
    (habit.stoppedOn && habit.stoppedOn <= date) ||
    (habit.recurrence.until && habit.recurrence.until < date)
  );
}

export function summaryLabel(habit: Habit) {
  const logged = habit.skipped + habit.completed + habit.unlogged;
  if (!logged) return "No check-ins yet";
  return [
    habit.completed + " done",
    habit.skipped && habit.skipped + " skipped",
    habit.unlogged && habit.unlogged + " unlogged",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function habitState(entry: HabitOccurrence | undefined, today: string) {
  if (!entry) return "none";
  if (entry.status === "completed") return "done";
  if (entry.status === "cancelled") return "skipped";
  return (entry.scheduledDay ?? entry.day) < today ? "unlogged" : "open";
}

export function habitHistory(habit: Habit, days: string[], today: string) {
  const entries = new Map(habit.occurrences.map((entry) => [entry.day, entry]));
  return days.map((day) => ({ day, state: habitState(entries.get(day), today) }));
}

/** An edited line, manual schedule or newer preview owns the next dialog.
 * A late result must be ignored even if its transport ignored cancellation. */
export class HabitPreviewRequest {
  private active?: AbortController;

  cancel() {
    this.active?.abort();
    this.active = undefined;
  }

  async run(load: (signal: AbortSignal) => Promise<HabitPreview>) {
    this.cancel();
    const controller = new AbortController();
    this.active = controller;
    try {
      const result = await load(controller.signal);
      return controller.signal.aborted ? undefined : result;
    } catch (error) {
      if (controller.signal.aborted) return;
      throw error;
    } finally {
      if (this.active === controller) this.active = undefined;
    }
  }
}
