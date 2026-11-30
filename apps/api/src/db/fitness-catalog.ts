import type { FitnessActivity, WorkoutProvider } from "../interfaces/fitness-catalog.ts";

const entries = "fitness-catalog.activity:";
const mappings = (provider: WorkoutProvider) => "fitness-catalog.mapping:" + provider + ":";

export class FitnessCatalogDatabase {
  constructor(private readonly kv: DurableObjectStorage["kv"]) {}

  activities() {
    return Array.from(this.kv.list<FitnessActivity>({ prefix: entries }), ([, entry]) => entry);
  }
  activity(id: string) {
    return this.kv.get<FitnessActivity>(entries + id);
  }
  add(activity: FitnessActivity) {
    this.kv.put(entries + activity.id, activity);
  }
  mapping(provider: WorkoutProvider, type: string) {
    return this.kv.get<string>(mappings(provider) + type);
  }
  mappings(provider: WorkoutProvider) {
    const prefix = mappings(provider);
    return new Map(
      [...this.kv.list<string>({ prefix })].map(([key, id]) => [key.slice(prefix.length), id]),
    );
  }
  setMapping(provider: WorkoutProvider, type: string, id: string | null) {
    const key = mappings(provider) + type;
    if (id === null) this.kv.delete(key);
    else this.kv.put(key, id);
  }
}
