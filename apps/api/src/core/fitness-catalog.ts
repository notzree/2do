import type { FitnessCatalogDatabase } from "../db/fitness-catalog.ts";
import type {
  ChangeFitnessMapping,
  CreateFitnessActivity,
  FitnessActivity,
  FitnessCatalogView,
  WorkoutProvider,
} from "../interfaces/fitness-catalog.ts";
import { workoutProvider } from "../interfaces/fitness-catalog.ts";
import {
  builtInWorkout,
  exerciseAliases,
  exercises,
  namedExercise,
  normalizeWorkoutType,
  providerTypes,
} from "../plugins/exercise-catalog.ts";
import { PlannerError } from "./planner-error.ts";

const builtIns = new Map<string, FitnessActivity>(
  Object.entries(exercises).map(([id, { label, kind, family }]) => [
    id,
    { id, label, kind, family, custom: false },
  ]),
);

export class FitnessCatalog {
  constructor(private readonly db: FitnessCatalogDatabase) {}

  named(label: string) {
    const builtIn = namedExercise(label);
    if (builtIn) return builtIns.get(builtIn);
    const normalized = label.trim().toLowerCase();
    return this.db.activities().find((entry) => entry.label.toLowerCase() === normalized);
  }
  resolve(provider: WorkoutProvider, source: string) {
    const override = this.db.mapping(provider, normalizeWorkoutType(provider, source));
    const entry = override && (builtIns.get(override) ?? this.db.activity(override));
    if (!entry) return { ...builtInWorkout(provider, source), overridden: false };
    const id = entry.id;
    const family = entry.family ?? id;
    // A provider alias can name a different activity than the user's selected one.
    const aliases = [entry.label, ...exerciseAliases(id), ...(entry.family ? exerciseAliases(family) : [])];
    return {
      ...entry,
      family,
      aliases: aliases.map((alias) => alias.toLowerCase()),
      overridden: true,
    };
  }
  list(googleTypes: string[]): FitnessCatalogView {
    const activities = [...builtIns.values(), ...this.db.activities()].sort((a, b) =>
      a.label.localeCompare(b.label),
    );
    const types = workoutProvider.options.flatMap((provider) => {
      const overrides = this.db.mappings(provider);
      const seen =
        provider === "google-health"
          ? googleTypes.map((s) => normalizeWorkoutType(provider, s))
          : [];
      const codes = new Set([
        ...Object.keys(providerTypes[provider]),
        ...seen,
        ...overrides.keys(),
      ]);
      return [...codes].sort().map((sourceType) => {
        const fallback = builtInWorkout(provider, sourceType);
        const id = overrides.get(sourceType);
        return {
          provider,
          sourceType,
          activityId:
            id ??
            (fallback.id === "other" && !Object.hasOwn(providerTypes[provider], sourceType)
              ? null
              : fallback.id),
          overridden: id !== undefined,
        };
      });
    });
    return { activities, types };
  }
  add(input: CreateFitnessActivity) {
    const existing = this.named(input.label);
    if (existing) {
      if (existing.custom && existing.kind === input.kind && existing.family === input.family)
        return existing;
      throw new PlannerError(409, "An activity already uses that name.");
    }
    const entry = { ...input, id: "custom-" + crypto.randomUUID(), custom: true };
    this.db.add(entry);
    return entry;
  }
  map(input: ChangeFitnessMapping) {
    const type = normalizeWorkoutType(input.provider, input.sourceType);
    if (!/[A-Z0-9]/.test(type)) throw new PlannerError(400, "Enter a tracker activity type.");
    if (input.activityId && !builtIns.has(input.activityId) && !this.db.activity(input.activityId))
      throw new PlannerError(400, "Choose an activity from this planner's catalog.");
    this.db.setMapping(input.provider, type, input.activityId);
    return type;
  }
}
