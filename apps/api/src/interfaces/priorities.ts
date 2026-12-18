import { z } from "zod";
import { taskId, timeZone, taskTags } from "./plan.ts";

export const prioritiesQuery = z.strictObject({ timeZone });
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
