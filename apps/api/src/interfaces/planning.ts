import { z } from "zod";
export * from "./habits.ts";
import { plan, schedule, recurrence, timeZone, taskId, taskStatus, taskTags, kind, workSession, itemReminder } from "./plan.ts";
export const planWindowQuery = z.object({ from: z.iso.date(), to: z.iso.date(), timeZone })
  .refine(({ from, to }) => from < to && Date.parse(to) - Date.parse(from) <= 21 * 86_400_000,
    "Choose up to three weeks. The end date is exclusive.");
export type PlanWindowQuery = z.infer<typeof planWindowQuery>;
export const reminderIndicator = z.strictObject({
  taskId, reminder: itemReminder, nextAt: z.number().nullable(), deliveryNote: z.string().optional(),
});
export type ReminderIndicator = z.infer<typeof reminderIndicator>;
export const planWindow = plan.extend({
  reminderIndicators: z.array(reminderIndicator),
  from: z.iso.date(), to: z.iso.date(), backlogCount: z.int().nonnegative(),
});
export type PlanWindow = z.infer<typeof planWindow>;
export const planRequest = z
  .strictObject({
    date: z.iso.date(),
    days: z.int().min(1).max(31).default(1),
    timeZone,
    startHour: z.int().min(0).max(23).default(9),
    endHour: z.int().min(1).max(24).default(17),
    minMinutes: z.int().min(1).max(480).default(5),
    taskIds: z.array(taskId).min(1).max(200).optional(),
  })
  .refine((o) => o.endHour > o.startHour, "Working hours must end after they start.");
export type PlanRequest = z.infer<typeof planRequest>;
export const allocation = z.object({
  taskId,
  title: z.string(),
  sessions: z.array(workSession),
  missingMinutes: z.number(),
  reason: z.string().nullable(),
});
export const proposal = z.object({
  revision: z.int(),
  request: planRequest,
  asOf: z.iso.datetime(),
  items: z.array(allocation),
});
export type ScheduleProposal = z.infer<typeof proposal>;
export const seriesEdit = z
  .strictObject({
    revision: z.int(),
    scope: z.enum(["following", "all"]),
    title: z.string().trim().min(1).max(240).optional(),
    stop: z.literal(true).optional(),
    recurrence: recurrence.optional(),
    schedule: schedule.optional(),
  })
  .refine(
    (v) => !!v.title || !!v.stop || !!v.recurrence || !!v.schedule,
    "Choose a change for the series.",
  );
export const overviewSource = z.object({
  id: z.string(),
  title: z.string(),
  day: z.iso.date(),
  value: z.number().nullable(),
  taskId: taskId.nullable(),
});
export const overviewCard = z.object({
  id: z.string(),
  label: z.string(),
  group: z.string(),
  unit: z.string(),
  value: z.number().nullable(),
  previous: z.number().nullable(),
  loggedDays: z.number(),
  missing: z.number(),
  sources: z.array(overviewSource),
});
const areaReport = z.object({
  areas: z.array(z.object({
    label: z.string(), completed: z.int(), cancelled: z.int(), skipped: z.int(), planned: z.int(), events: z.int(),
    logged: z.int(), minutes: z.int().nullable(),
    comparison: z.object({
      peer: z.string(), samples: z.int(), otherSamples: z.int(), average: z.int(),
      otherAverage: z.int(), percent: z.int(),
    }).nullable(),
  })),
  records: z.array(z.object({
    id: taskId, title: z.string(), day: z.iso.date(), tags: taskTags, kind, status: taskStatus,
    minutes: z.number().nullable(), metric: z.string().nullable(),
  })),
});
export type AreaReport = z.infer<typeof areaReport>;
export const overview = z.object({
  activity: areaReport,
  from: z.iso.date(),
  to: z.iso.date(),
  cards: z.array(overviewCard),
});

export const assignDay = z
  .strictObject({
    date: z.iso.date(),
    timeZone,
    items: z
      .array(z.strictObject({ id: taskId, revision: z.int().nonnegative() }))
      .min(1)
      .max(200),
  })
  .refine(
    (v) => new Set(v.items.map((i) => i.id)).size === v.items.length,
    "Choose each task once",
  );
