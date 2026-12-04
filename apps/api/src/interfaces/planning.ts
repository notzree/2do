import { z } from "zod";
import { schedule, recurrence, timeZone, taskId, workSession } from "./plan.ts";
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
export const overview = z.object({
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
