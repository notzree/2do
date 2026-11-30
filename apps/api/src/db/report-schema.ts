import { index, integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { Goal } from "../interfaces/plugin-reports.ts";
import { tasks } from "./schema.ts";

export const metricObservations = sqliteTable(
  "plugin_metric_observation",
  {
    taskId: text()
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    typeId: text().notNull(),
    sourceKey: text().notNull(),
    metricId: text().notNull(),
    metricVersion: integer().notNull(),
    day: text().notNull(),
    value: real(),
    revision: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.taskId, t.typeId, t.sourceKey, t.metricId] }),
    index("plugin_metric_period").on(t.metricId, t.metricVersion, t.day),
  ],
);

export const reportCalendar = sqliteTable("plugin_report_calendar", {
  id: integer().primaryKey(),
  timeZone: text().notNull(),
});

export const reportGoals = sqliteTable("plugin_goal", {
  id: text().primaryKey(),
  creation: text().notNull(),
  document: text({ mode: "json" }).$type<Goal>().notNull(),
});

export const connectedWorkouts = sqliteTable(
  "connected_workout",
  {
    id: text().primaryKey(),
    account: text().notNull(),
    scan: text().notNull(),
    day: text().notNull(),
    activity: text().notNull(),
    start: text().notNull(),
    minutes: real().notNull(),
    elapsedMinutes: real().notNull(),
    km: real(),
    running: integer({ mode: "boolean" }).notNull(),
  },
  (t) => [index("workout_account_start").on(t.account, t.start)],
);

export const workoutLinks = sqliteTable("workout_task_link", {
  workoutId: text()
    .primaryKey()
    .references(() => connectedWorkouts.id, { onDelete: "cascade" }),
  taskId: text().unique(),
  state: text().notNull(),
  revision: integer(),
  subtypeRevision: text(),
  question: text().unique(),
  choices: text().notNull().default("{}"),
  metricSource: text().notNull().default("wearable"),
  completedHere: integer().notNull().default(0),
});
export const mailAttention = sqliteTable(
  "gmail_attention",
  {
    id: text().primaryKey(),
    thread: text().notNull(),
    item: text().notNull(),
    title: text().notNull(),
    mode: text().notNull(),
    due: integer(),
    sourceTime: integer().notNull(),
    source: text().notNull(),
  },
  (t) => [
    index("mail_attention_due").on(t.due),
    index("mail_attention_thread").on(t.thread, t.sourceTime),
  ],
);
export const connectedWorkoutMetrics = sqliteTable(
  "connected_workout_metric",
  {
    workoutId: text()
      .notNull()
      .references(() => connectedWorkouts.id, { onDelete: "cascade" }),
    metricId: text().notNull(),
    metricVersion: integer().notNull(),
    day: text().notNull(),
    value: real(),
  },
  (t) => [
    primaryKey({ columns: [t.workoutId, t.metricId] }),
    index("workout_metric_period").on(t.metricId, t.metricVersion, t.day),
  ],
);

// Only incomplete provider scans are buffered. A failed page never publishes a
// second copy of a session while its replacement ID is being reconciled.
export const pendingWorkouts = sqliteTable("pending_workout", {
  account: text().notNull(),
  scan: text().notNull(),
  id: text().notNull(),
  record: text({ mode: "json" }).$type<import("../interfaces/connectors.ts").RecordedWorkout>().notNull(),
}, (t) => [primaryKey({ columns: [t.account, t.scan, t.id] })]);
