import { and, desc, eq, gte, lt, ne, sql, type SQL } from "drizzle-orm";
import type { RecordedWorkout, WorkoutSweepWindow } from "../interfaces/connectors.ts";
import { reconciledSessions, replacementIds } from "../connectors/workout-reconciliation.ts";
import { reportingDay } from "../interfaces/plugin-reports.ts";
import { activityObservations } from "../plugins/fitness.ts";
import type { PlannerStore } from "./planner.ts";
import type { FitnessCatalog } from "../core/fitness-catalog.ts";
import {
  connectedWorkouts,
  connectedWorkoutMetrics,
  metricObservations,
  pendingWorkouts,
  workoutLinks,
} from "./report-schema.ts";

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
    private readonly catalog: FitnessCatalog,
    private readonly onRemove?: (id: string) => void,
  ) {}

  private normalize<T extends RecordedWorkout>(row: T) {
    return {
      ...row,
      running: this.catalog.resolve("google-health", row.activity).family === "run",
    };
  }

  private replaceMetrics(row: RecordedWorkout & { day: string }) {
    const table = connectedWorkoutMetrics;
    this.store.delete(table).where(eq(table.workoutId, row.id)).run();
    const observations = activityObservations(row, row.running, row.elapsedMinutes);
    this.store
      .insert(table)
      .values(observations.map(({ sourceKey, ...value }) => ({ workoutId: row.id, ...value })))
      .run();
  }

  types() {
    return this.store
      .selectDistinct({ activity: connectedWorkouts.activity })
      .from(connectedWorkouts)
      .all()
      .map(({ activity }) => activity);
  }

  remap(type: string, onRecord: (row: RecordedWorkout, day: string, account: string) => void) {
    const table = connectedWorkouts;
    // Google exercise types were historically persisted as lower-case, space-separated codes.
    const rows = this.store
      .select()
      .from(table)
      .where(sql`upper(replace(replace(trim(${table.activity}), ' ', '_'), '-', '_')) = ${type}`)
      .all();
    for (const row of rows) {
      const next = this.normalize(row);
      if (row.running !== next.running) {
        this.store.update(table).set({ running: next.running }).where(eq(table.id, row.id)).run();
        this.replaceMetrics(next);
      }
      onRecord(next, row.day, row.account);
    }
    return rows.length > 0;
  }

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
      const pending = pendingWorkouts;
      const accountPending = eq(pending.account, account);
      this.store
        .delete(pending)
        .where(and(accountPending, ne(pending.scan, scan)))
        .run();
      if (!fullSweepComplete && !window?.complete) {
        for (const record of rows) {
          this.store
            .insert(pending)
            .values({ account, scan, id: record.id, record })
            .onConflictDoUpdate({
              target: [pending.account, pending.scan, pending.id],
              set: { record },
            })
            .run();
        }
        return false;
      }

      const table = connectedWorkouts;
      const covered = this.store
        .select()
        .from(table)
        .where(
          and(
            eq(table.account, account),
            window && gte(table.start, window.from),
            window && lt(table.start, window.to),
          ),
        )
        .all();
      const byId = new Map(covered.map((row) => [row.id, row]));
      // Includes pages committed by the old importer and completed-page RPC retries.
      const snapshot = new Map<string, RecordedWorkout>(
        covered.filter((row) => row.scan === scan).map((row) => [row.id, row]),
      );
      for (const { record } of this.store.select().from(pending).where(accountPending).all())
        snapshot.set(record.id, record);
      for (const row of rows) snapshot.set(row.id, row);
      const sessions = reconciledSessions(snapshot.values()).map((row) => this.normalize(row));
      const live = new Set(sessions.map((row) => row.id));
      const withdrawn = covered.filter((row) => !live.has(row.id));
      const replacements = replacementIds(
        withdrawn,
        sessions.filter(
          (row) =>
            !byId.has(row.id) && (!window || (row.start >= window.from && row.start < window.to)),
        ),
      );
      let changed = false;
      for (const row of sessions) {
        const day = reportingDay(zone, new Date(row.start));
        const previous =
          byId.get(row.id) ?? this.store.select().from(table).where(eq(table.id, row.id)).get();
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
          continue;
        }
        const { id, start, activity, elapsedMinutes, minutes, km, running } = row;
        const values = {
          id,
          start,
          activity,
          elapsedMinutes,
          minutes,
          km,
          running,
          account,
          scan,
          day,
        };
        this.store
          .insert(table)
          .values(values)
          .onConflictDoUpdate({ target: table.id, set: values })
          .run();
        this.replaceMetrics({ ...row, day });
        const predecessor = replacements.get(row.id);
        if (predecessor)
          this.store
            .update(workoutLinks)
            .set({ workoutId: row.id })
            .where(eq(workoutLinks.workoutId, predecessor))
            .run();
        changed = true;
      }
      for (const { id } of withdrawn) {
        this.onRemove?.(id);
        this.store.delete(table).where(eq(table.id, id)).run();
        changed = true;
      }
      for (const row of sessions) onRecord?.(row, reportingDay(zone, new Date(row.start)));
      this.store.delete(pending).where(accountPending).run();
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
    this.store.delete(pendingWorkouts).where(eq(pendingWorkouts.account, account)).run();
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
      .all()
      .map((row) => {
        const exercise = this.catalog.resolve("google-health", row.activity);
        return { ...row, ...(exercise.overridden && { exerciseLabel: exercise.label }) };
      });
  }
}
