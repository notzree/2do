import { Temporal } from "@js-temporal/polyfill";
import type { z } from "zod";
import type { overviewCard, overviewSource } from "../interfaces/planning.ts";
import type { Task } from "../interfaces/plan.ts";
import { areaReport } from "./area-insights.ts";
import { overviewTasks } from "../db/overview.ts";
import type { TaskPlugins } from "./task-plugins.ts";
import { cutoff } from "./schedule-allocation.ts";
import { reportingDay } from "../interfaces/plugin-reports.ts";
type Card = z.infer<typeof overviewCard>;
type Source = z.infer<typeof overviewSource>;
export class PlannerOverview {
  constructor(
    private sql: SqlStorage,
    private plugins: TaskPlugins,
    private zone: () => string,
  ) {}
  migrate() {
    this.sql.exec(`CREATE INDEX IF NOT EXISTS overview_tag_created ON task(json_extract(document,'$.createdDate'))
      WHERE json_array_length(document,'$.tags')>0;
      CREATE INDEX IF NOT EXISTS overview_metric_day ON plugin_metric_observation(day,taskId);
      CREATE INDEX IF NOT EXISTS overview_workout_day ON connected_workout(day,id)`);
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS planner_completion(taskId TEXT, revision INTEGER, title TEXT, at INTEGER, done INTEGER, PRIMARY KEY(taskId,revision)); CREATE INDEX IF NOT EXISTS planner_completion_time ON planner_completion(at); CREATE TABLE IF NOT EXISTS planner_deadline_outcome(taskId TEXT,cutoff INTEGER,title TEXT,done INTEGER,PRIMARY KEY(taskId,cutoff)); CREATE INDEX IF NOT EXISTS deadline_cutoff ON planner_deadline_outcome(cutoff)",
    );
    if (
      this.sql.exec("SELECT 1 FROM sqlite_master WHERE name='planner_deadline_baseline'").toArray()
        .length
    )
      return;
    this.sql.exec(
      "CREATE TABLE planner_deadline_baseline(since INTEGER); INSERT INTO planner_deadline_baseline VALUES(unixepoch()*1000)",
    );
    for (const row of this.sql
      .exec<{ document: string }>(
        "SELECT document FROM task WHERE json_extract(document,'$.kind')='task' AND json_extract(document,'$.due.type') IS NOT NULL",
      )
      .toArray())
      this.changed(JSON.parse(row.document));
  }
  changed(task: Task, previous?: Task, now = Date.now()) {
    if (
      task.kind === "task" &&
      (previous ? previous.completed !== task.completed : task.completed && task.completedAt)
    )
      this.sql.exec(
        "INSERT OR IGNORE INTO planner_completion VALUES(?,?,?,?,?)",
        task.id,
        task.revision,
        task.title,
        now,
        Number(task.completed),
      );
    const old = cutoff(previous?.due, this.zone()),
      at = cutoff(task.due, this.zone());
    if (previous && (old !== at || task.status === "cancelled" || task.kind !== "task" || JSON.stringify(previous.due) !== JSON.stringify(task.due)))
      this.sql.exec(
        "DELETE FROM planner_deadline_outcome WHERE taskId=? AND cutoff>?",
        task.id,
        now,
      );
    if (task.kind !== "task" || task.status === "cancelled" || !Number.isFinite(at) || at < now) return;
    this.sql.exec(
      "DELETE FROM planner_deadline_outcome WHERE taskId=? AND cutoff>? AND cutoff<>?",
      task.id,
      now,
      at,
    );
    this.sql.exec(
      "INSERT INTO planner_deadline_outcome VALUES(?,?,?,?) ON CONFLICT(taskId,cutoff) DO UPDATE SET title=excluded.title,done=excluded.done",
      task.id,
      at,
      task.title,
      Number(task.completed),
    );
  }
  reconcileDeadlines(tasks: Task[], now = Date.now()) {
    this.sql.exec("DELETE FROM planner_deadline_outcome WHERE cutoff>?", now);
    for (const task of tasks) {
      if (task.kind !== "task" || task.status === "cancelled" || !task.due) continue;
      const at = cutoff(task.due, this.zone());
      if (!Number.isFinite(at) || at < now) continue;
      this.sql.exec(
        "INSERT INTO planner_deadline_outcome VALUES(?,?,?,?) ON CONFLICT(taskId,cutoff) DO UPDATE SET title=excluded.title,done=excluded.done",
        task.id,
        at,
        task.title,
        Number(task.completed),
      );
    }
  }
  removed(id: string) {
    this.sql.exec(
      "DELETE FROM planner_deadline_outcome WHERE taskId=? AND cutoff>?",
      id,
      Date.now(),
    );
  }
  read(from: string, to: string) {
    const timeZone = this.zone(),
      start = Temporal.PlainDate.from(from);
    const prev = start.subtract({ days: start.until(to).days }).toString(),
      cards: Card[] = [];
    const periodTasks = overviewTasks(this.sql, prev, to,
      Temporal.PlainDate.from(prev).toZonedDateTime(timeZone).epochMilliseconds,
      Temporal.PlainDate.from(to).toZonedDateTime(timeZone).epochMilliseconds);
    const tasks = new Map(periodTasks.map((t) => [t.id, t]));
    const add = (
      id: string,
      label: string,
      group: string,
      unit: string,
      rows: Source[],
      average = false,
      emptyZero = false,
    ) => {
      const recent = rows.filter((r) => r.day >= from && r.day < to);
      const before = rows.filter((r) => r.day >= prev && r.day < from);
      const value = (period: Source[]) => {
        const known = period.filter((r) => r.value !== null),
          days = new Set(known.map((r) => r.day)).size;
        return days
          ? known.reduce((s, r) => s + r.value!, 0) / (average ? days : 1)
          : emptyZero
            ? 0
            : null;
      };
      cards.push({
        id,
        label,
        group,
        unit,
        value: value(recent),
        previous: value(before),
        loggedDays: new Set(recent.filter((r) => r.value !== null).map((r) => r.day)).size,
        missing: recent.filter((r) => r.value === null).length,
        sources: recent,
      });
    };
    const record = (task: Task, day: string): Source => ({
      id: task.id,
      taskId: task.id,
      title: task.title,
      day,
      value: 1,
    });
    const completions = this.sql
      .exec<{ taskId: string; title: string; at: number }>(
        "SELECT taskId,title,at FROM planner_completion WHERE done=1 AND at>=? AND at<? ORDER BY at",
        Temporal.PlainDate.from(prev).toZonedDateTime(timeZone).epochMilliseconds,
        Temporal.PlainDate.from(to).toZonedDateTime(timeZone).epochMilliseconds,
      )
      .toArray();
    add(
      "planner.completed",
      "Task completions",
      "Planner",
      "completions",
      completions.map((r) => ({
        id: r.taskId,
        taskId: tasks.has(r.taskId) ? r.taskId : null,
        title: r.title,
        day: reportingDay(timeZone, new Date(r.at)),
        value: 1,
      })),
      false,
      true,
    );
    add(
      "planner.carried",
      "Tasks carried over",
      "Planner",
      "moves",
      periodTasks.flatMap((t) => (t.carriedFrom ?? []).map((d) => record(t, d))),
      false,
      true,
    );
    const history = this.sql
      .exec<{ taskId: string; title: string; cutoff: number }>(
        "SELECT taskId,title,cutoff FROM planner_deadline_outcome WHERE cutoff>=? AND cutoff<=? AND done=0",
        Temporal.PlainDate.from(prev).toZonedDateTime(timeZone).epochMilliseconds,
        Math.min(
          Date.now(),
          Temporal.PlainDate.from(to).add({ days: 1 }).toZonedDateTime(timeZone).epochMilliseconds,
        ),
      )
      .toArray();
    add(
      "planner.missed",
      "Deadlines missed",
      "Planner",
      "deliverables",
      history.map((r) => ({
        id: r.taskId,
        taskId: tasks.has(r.taskId) ? r.taskId : null,
        title: r.title,
        day: reportingDay(timeZone, new Date(r.cutoff - 1)),
        value: 1,
      })),
      false,
      true,
    );
    const coverage = reportingDay(
      timeZone,
      new Date(
        this.sql.exec<{ since: number }>("SELECT since FROM planner_deadline_baseline").one().since,
      ),
    );
    for (const card of cards.filter(
      (c) => c.id === "planner.missed" || c.id === "planner.completed",
    )) {
      if (from < coverage && !card.value) card.value = null;
      if (prev < coverage && !card.previous) card.previous = null;
    }
    add(
      "planner.events",
      "Scheduled events",
      "Planner",
      "events",
      periodTasks.flatMap((task) => {
        if (task.kind !== "event" || !task.schedule || task.schedule.type === "window") return [];
        const day =
          task.schedule.type === "day"
            ? task.schedule.date
            : reportingDay(timeZone, new Date(task.schedule.start));
        return [record(task, day)];
      }),
      false,
      true,
    );
    add(
      "planner.session-minutes",
      "Allocated work time",
      "Work sessions",
      "min",
      periodTasks.flatMap((task) =>
        (task.workSessions ?? []).map((session) => ({
          ...record(task, reportingDay(timeZone, new Date(session.start))),
          id: task.id + session.start,
          value: (Date.parse(session.end) - Date.parse(session.start)) / 60000,
        })),
      ),
    );
    const metrics = this.plugins.overview();
    for (const { group, metric, average, label } of metrics) {
      const rows = this.plugins.workflows.reports.sources(metric, prev, to);
      add(metric.id, label ?? metric.label, group, metric.unit, rows, average);
    }
    const actuals = new Map<string, { day: string; minutes: number; metric: string }>();
    // Choose one confirmed metric per task. Do not add allocated sessions,
    // exercise-specific duplicates or planned estimates to actual time.
    for (const id of ["fitness.minutes", "productivity.minutes"]) {
      for (const row of cards.find(card => card.id === id)?.sources ?? []) {
        if (row.taskId && row.value !== null && !actuals.has(row.taskId))
          actuals.set(row.taskId, { day: row.day, minutes: row.value, metric: id });
      }
    }
    return { from, to, cards, activity: areaReport(periodTasks, actuals, from, to, timeZone) };
  }
}
