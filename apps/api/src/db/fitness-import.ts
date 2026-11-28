import { and, desc, eq, gte, lt, ne, notInArray, sql, type SQL } from "drizzle-orm";
import type { RecordedWorkout, WorkoutSweepWindow } from "../interfaces/connectors.ts";
import { reportingDay } from "../interfaces/plugin-reports.ts";
import { activityObservations } from "../plugins/fitness.ts";
import type { PlannerStore } from "./planner.ts";
import { connectedWorkouts, connectedWorkoutMetrics, metricObservations, workoutLinks } from "./report-schema.ts";

// A linked session contributes the selected measurements once, including after a manual correction.
export function reportObservations(store: PlannerStore) {
  const manual = metricObservations,
    imported = connectedWorkoutMetrics;
  return store
    .select({
      taskId: manual.taskId,
      sourceKey: manual.sourceKey,
      metricId: manual.metricId,
      metricVersion: manual.metricVersion,
      day: manual.day,
      value: manual.value,
    })
    .from(manual)
    .where(
      sql`(${manual.typeId} != 'fitness.activity' OR NOT EXISTS (SELECT 1 FROM ${workoutLinks} l WHERE l.taskId=${manual.taskId} AND l.metricSource='wearable'))`,
    )
    .unionAll(
      store
        .select({
          taskId: imported.workoutId,
          sourceKey: sql<string>`'activity'`.as("sourceKey"),
          metricId: imported.metricId,
          metricVersion: imported.metricVersion,
          day: imported.day,
          value: imported.value,
        })
        .from(imported)
        .where(
          sql`NOT EXISTS (SELECT 1 FROM ${workoutLinks} l WHERE l.workoutId=${imported.workoutId} AND l.metricSource='manual' AND EXISTS (SELECT 1 FROM ${manual} m WHERE m.taskId=l.taskId AND m.typeId='fitness.activity'))`,
        ),
    )
    .as("report_observations");
}

export class FitnessImports {
  constructor(
    private readonly store: PlannerStore,
    private readonly onRemove?: (id: string) => void,
  ) {}

  apply(
    account: string,
    scan: string,
    rows: RecordedWorkout[],
    fullSweepComplete: boolean,
    zone: string,
    window?: WorkoutSweepWindow,
    onRecord?: (row: RecordedWorkout, day: string) => void,
  ) {
    return this.store.transaction(() => {
      let changed = false;
      for (const row of rows) {
        const day = reportingDay(zone, new Date(row.start));
        const table = connectedWorkouts;
        const previous = this.store.select().from(table).where(eq(table.id, row.id)).get();
        if (previous && previous.account !== account) throw new Error("Workout account changed");
        if (
          previous &&
          previous.start === row.start &&
          previous.activity === row.activity &&
          previous.minutes === row.minutes &&
          previous.elapsedMinutes === row.elapsedMinutes &&
          previous.km === row.km &&
          previous.running === row.running &&
          previous.day === day
        ) {
          if (!window?.singlePage && previous.scan !== scan)
            this.store.update(table).set({ scan }).where(eq(table.id, row.id)).run();
          onRecord?.(row, day);
          continue;
        }
        const values = { ...row, account, scan, day };
        this.store
          .insert(table)
          .values(values)
          .onConflictDoUpdate({ target: table.id, set: values })
          .run();
        this.store
          .delete(connectedWorkoutMetrics)
          .where(eq(connectedWorkoutMetrics.workoutId, row.id))
          .run();
        const observations = activityObservations({ ...row, day }, row.running, row.elapsedMinutes);
        this.store
          .insert(connectedWorkoutMetrics)
          .values(observations.map(({ sourceKey, ...value }) => ({ workoutId: row.id, ...value })))
          .run();
        onRecord?.(row, day);
        changed = true;
      }
      // A partial or failed scan can never retract a previously imported workout.
      if (fullSweepComplete || window?.complete) {
        const removed = this.remove(
          and(
            eq(connectedWorkouts.account, account),
            window && gte(connectedWorkouts.start, window.from),
            window && lt(connectedWorkouts.start, window.to),
            window?.singlePage
              ? notInArray(
                  connectedWorkouts.id,
                  rows.map((row) => row.id),
                )
              : ne(connectedWorkouts.scan, scan),
          )!,
        );
        changed ||= removed;
      }
      return changed;
    });
  }

  private remove(where: SQL) {
    const removed = this.store
      .select({ id: connectedWorkouts.id })
      .from(connectedWorkouts)
      .where(where)
      .all();
    if (!removed.length) return false;
    for (const { id } of removed) this.onRemove?.(id);
    this.store.delete(connectedWorkouts).where(where).run();
    return true;
  }

  clear(account: string) {
    return this.remove(eq(connectedWorkouts.account, account));
  }

  range(account: string, from: string, to: string) {
    const w = connectedWorkouts;
    return this.store
      .select()
      .from(w)
      .where(and(eq(w.account, account), gte(w.day, from), lt(w.day, to)))
      .orderBy(w.start, w.id)
      .limit(501)
      .all();
  }
  recent() {
    const w = connectedWorkouts;
    return this.store
      .select({ activity: w.activity, start: w.start, minutes: w.minutes, km: w.km })
      .from(w)
      .orderBy(desc(w.start), w.id)
      .limit(5)
      .all();
  }
}
