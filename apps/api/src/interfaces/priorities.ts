import { z } from "zod";
import { taskId, timeZone, taskTags } from "./plan.ts";

export const prioritiesQuery = z.strictObject({ timeZone, tuning: z.literal("1").optional() });
const areaId = z.string().min(1).max(1024);
const area = z.strictObject({ id: areaId, label: z.string() });
const tuning = z.strictObject({
  revision: z.int().nonnegative(),
  muted: z.boolean(),
  focus: area.nullable(),
  areas: z.array(area),
  question: z.strictObject({ left: area, right: area }).nullable(),
  learned: z.array(area.extend({ weight: z.number(), answers: z.int().positive() })),
});
const version = { timeZone, day: z.iso.date(), revision: z.int().nonnegative() };
export const priorityFeedback = z.discriminatedUnion("action", [
  z.strictObject({
    ...version,
    action: z.literal("compare"),
    left: areaId,
    right: areaId,
    answer: z.enum(["left", "right", "equal", "skip"]),
  }),
  z.strictObject({ ...version, action: z.literal("focus"), id: areaId.nullable() }),
  z.strictObject({ ...version, action: z.literal("mute"), muted: z.boolean() }),
  z.strictObject({ ...version, action: z.literal("reset") }),
]);
export type PriorityFeedback = z.infer<typeof priorityFeedback>;
export type PriorityArea = z.infer<typeof area>;
export type PriorityTuning = z.infer<typeof tuning>;
export const rankedTask = z.strictObject({
  id: taskId,
  revision: z.int(),
  title: z.string(),
  minutes: z.number().nullable(),
  reason: z.string(),
  tags: taskTags,
  goal: z.string().nullable(),
});
export const priorities = z.strictObject({
  day: z.iso.date(),
  availableAt: z.iso.datetime().optional(),
  tuning: tuning.optional(),
  ready: z.array(rankedTask).max(5),
  blocked: z.array(z.object({ id: taskId, title: z.string(), blocker: z.string() })).max(3),
  commitment: z
    .object({
      id: taskId,
      title: z.string(),
      start: z.string(),
      end: z.string(),
    })
    .nullable(),
  mail: z
    .array(z.object({ id: z.string(), title: z.string(), kind: z.string(), createdAt: z.string() }))
    .max(3),
  nextChange: z.number(),
});
export type Priorities = z.infer<typeof priorities>;
