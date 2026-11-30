import { z } from "zod";

export const fitnessKind = z.enum(["strength", "cardio", "sport", "mobility", "mixed", "other"]);
export type FitnessKind = z.infer<typeof fitnessKind>;
export const workoutProvider = z.enum(["google-health", "apple-health"]);
export type WorkoutProvider = z.infer<typeof workoutProvider>;
export const activityName = z.string().trim().min(1).max(100);
const activityId = z.string().min(1).max(64);
const sourceType = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9_ -]+$/i);

export const createFitnessActivity = z.strictObject({
  label: activityName,
  kind: fitnessKind,
  family: z.literal("run").optional(),
});
export type CreateFitnessActivity = z.infer<typeof createFitnessActivity>;
export const fitnessActivity = createFitnessActivity.extend({
  id: activityId,
  custom: z.boolean(),
  family: activityId.optional(),
});
export type FitnessActivity = z.infer<typeof fitnessActivity>;

export const changeFitnessMapping = z.strictObject({
  provider: workoutProvider,
  sourceType,
  activityId: activityId.nullable(),
});
export type ChangeFitnessMapping = z.infer<typeof changeFitnessMapping>;

export const fitnessCatalog = z.object({
  activities: z.array(fitnessActivity),
  types: z.array(
    z.object({
      provider: workoutProvider,
      sourceType: z.string(),
      activityId: activityId.nullable(),
      overridden: z.boolean(),
    }),
  ),
});
export type FitnessCatalogView = z.infer<typeof fitnessCatalog>;
