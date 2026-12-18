import { z } from "zod";
import { recurrence, taskId, taskStatus, taskTags, timeZone } from "./plan.ts";

const title = z.string().trim().min(1).max(240);
const clock = z.iso.time({ precision: -1 });
export const habitPreviewInput = z.strictObject({
  text: title,
  date: z.iso.date(),
  timeZone,
});
export type HabitPreviewInput = z.infer<typeof habitPreviewInput>;

// A habit is a scheduled task series. Keep wall clocks local until the reviewed
// first day has been chosen, including when the next matching weekday is later.
export const habitDraft = z.strictObject({
  title,
  rawInput: title.optional(),
  start: z.iso.date(),
  recurrence: recurrence.refine(
    (rule) =>
      !rule.afterCompletion &&
      (!rule.weekdays ||
        (rule.frequency === "weekly" && new Set(rule.weekdays).size === rule.weekdays.length)),
    "Choose specific weekdays only for a weekly schedule.",
  ),
  clock: clock.optional(),
  durationMinutes: z.int().min(1).max(1440).optional(),
  reminder: z
    .union([z.strictObject({ minutes: z.int().min(0).max(43200) }), z.strictObject({ clock })])
    .nullable()
    .optional(),
  study: z.boolean().optional(),
  supportsGoalId: taskId.optional(),
  tags: taskTags.optional(),
});
export type HabitDraft = z.infer<typeof habitDraft>;
export const habitPreview = z.strictObject({
  draft: habitDraft,
  source: z.enum(["detected", "choose", "unsupported", "offline"]),
});
export type HabitPreview = z.infer<typeof habitPreview>;

export const habitQuery = z.strictObject({
  date: z.iso.date().describe("Last day of the 28-day history, inclusive."),
  detail: z
    .enum(["summary", "daily"])
    .optional()
    .describe("Summary returns counts and the selected day's task. Request daily for all 28 days."),
  seriesId: taskId.optional().describe("Limit history to a single habit."),
  after: taskId.optional().describe("Cursor from the preceding page."),
});
export type HabitQuery = z.infer<typeof habitQuery>;
export const habitOccurrence = z.strictObject({
  id: taskId,
  day: z.iso.date(),
  revision: z.int(),
  status: taskStatus,
  scheduledDay: z.iso.date().nullable(),
});
export type HabitOccurrence = z.infer<typeof habitOccurrence>;
export const habit = z.strictObject({
  id: taskId,
  title,
  recurrence,
  firstDay: z.iso.date(),
  stoppedOn: z.iso.date().nullable(),
  clock: clock.optional(),
  durationMinutes: z.int().nullable(),
  tags: taskTags.optional(),
  occurrences: z.array(habitOccurrence),
  nextDay: z.iso.date().nullable(),
  completed: z.int(),
  skipped: z.int(),
  unlogged: z.int(),
});
export type Habit = z.infer<typeof habit>;
export const habitReport = z.strictObject({
  from: z.iso.date(),
  through: z.iso.date(),
  revision: z.int(),
  habits: z.array(habit),
  nextCursor: taskId.nullable(),
});
export type HabitReport = z.infer<typeof habitReport>;

/** First selected weekday on or after the chosen start, independent of browser zone. */
export function firstHabitDay(start: string, rule: HabitDraft["recurrence"]) {
  if (rule.frequency !== "weekly" || !rule.weekdays?.length) return start;
  const date = new Date(start + "T00:00:00Z");
  const weekday = date.getUTCDay() || 7;
  const offset = Math.min(...rule.weekdays.map((day) => (day - weekday + 7) % 7));
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
