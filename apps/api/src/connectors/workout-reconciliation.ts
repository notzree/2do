import type { RecordedWorkout } from "../interfaces/connectors.ts";
import { googleExercise } from "../plugins/exercise-catalog.ts";

// A detected session and its more specific edit can coexist in the reconciled
// feed. Require a unique interval match within that exercise family.
export function reconciledSessions(records: Iterable<RecordedWorkout>) {
  const sessions = new Map(Array.from(records, (row) => [row.id, row]));
  const families = new Map<string, { base: RecordedWorkout[]; variants: RecordedWorkout[] }>();
  for (const row of sessions.values()) {
    const { id, family } = googleExercise(row.activity);
    const group = families.get(family) ?? { base: [], variants: [] };
    (id === family ? group.base : group.variants).push(row);
    families.set(family, group);
  }
  for (const { base, variants } of families.values()) {
    for (const [variant, original] of replacementIds(base, variants)) {
      const originalTime = Date.parse(sessions.get(original)?.updatedAt ?? "");
      const variantTime = Date.parse(sessions.get(variant)?.updatedAt ?? "");
      sessions.delete(originalTime > variantTime ? variant : original);
    }
  }
  return [...sessions.values()];
}

// Match a withdrawn provider ID to its successor only when both sides have one
// candidate. Adjacent workouts and ambiguous overlaps keep separate identities.
export function replacementIds(withdrawn: RecordedWorkout[], arrivals: RecordedWorkout[]) {
  const start = (row: RecordedWorkout) => Date.parse(row.start);
  const old = withdrawn.toSorted((a, b) => start(a) - start(b));
  const incoming = arrivals.toSorted((a, b) => start(a) - start(b));
  const matches = new Map<string, string[]>();
  const counts = new Map<string, number>();
  let first = 0;
  for (const row of incoming) {
    const time = start(row);
    while (first < old.length && start(old[first]) < time - 60000) first++;
    for (let i = first; i < old.length && start(old[i]) <= time + 60000; i++) {
      const previous = old[i];
      const end = time + row.elapsedMinutes * 60000;
      const priorEnd = start(previous) + previous.elapsedMinutes * 60000;
      const overlap = Math.min(end, priorEnd) - Math.max(time, start(previous));
      if (
        Math.abs(end - priorEnd) > 60000 ||
        overlap < 0.9 * Math.max(row.elapsedMinutes, previous.elapsedMinutes) * 60000
      )
        continue;
      const ids = matches.get(row.id) ?? [];
      ids.push(previous.id);
      matches.set(row.id, ids);
      counts.set(previous.id, (counts.get(previous.id) ?? 0) + 1);
    }
  }
  return new Map(
    [...matches].flatMap(([id, prior]) =>
      prior.length === 1 && counts.get(prior[0]) === 1 ? [[id, prior[0]] as const] : [],
    ),
  );
}
