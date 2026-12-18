import type { Task } from "../interfaces/plan.ts";

const pageSize = 32;
type SeriesRow = {
  id: string;
  firstDay: string;
  template: string;
  root: string;
  stoppedOn: string | null;
  nextDay: string | null;
};

export class HabitDatabase {
  constructor(private readonly sql: SqlStorage) {}

  // Series are owned by Recurrences, including their migrations. Only creation
  // receipts and the explicit stop date need storage beyond the existing tasks.
  migrate() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS habit_receipt(
        id TEXT PRIMARY KEY REFERENCES task(id) ON DELETE CASCADE,
        creation TEXT,
        stoppedOn TEXT
      )`);
  }

  creation(id: string) {
    return this.sql
      .exec<{ creation: string | null }>("SELECT creation FROM habit_receipt WHERE id=?", id)
      .toArray()[0]?.creation;
  }

  remember(id: string, creation: string) {
    this.sql.exec("INSERT INTO habit_receipt(id,creation) VALUES(?,?)", id, creation);
  }

  stop(id: string, day: string) {
    this.sql.exec(
      "INSERT INTO habit_receipt(id,stoppedOn) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET stoppedOn=excluded.stoppedOn",
      id,
      day,
    );
  }

  resume(id: string) {
    this.sql.exec(
      "UPDATE habit_receipt SET stoppedOn=NULL WHERE id=? AND stoppedOn IS NOT NULL",
      id,
    );
  }

  // A date with a note, dependency or recorded outcome is user work. It must
  // survive an end-series command even if its title and schedule never changed.
  future(id: string, after: string) {
    const rows = this.sql
      .exec<{ document: string; keep: number }>(
        `
      SELECT t.document, (
        EXISTS(SELECT 1 FROM calendar_link WHERE taskId=t.id) OR
        EXISTS(SELECT 1 FROM side_chat WHERE json_extract(comment,'$.taskId')=t.id) OR
        EXISTS(SELECT 1 FROM task WHERE parentId=t.id) OR
        EXISTS(SELECT 1 FROM dependency WHERE prerequisite=t.id OR dependent=t.id) OR
        EXISTS(SELECT 1 FROM workout_task_link WHERE taskId=t.id) OR
        EXISTS(SELECT 1 FROM task_capture WHERE taskId=t.id) OR
        EXISTS(SELECT 1 FROM task_subtype WHERE taskId=t.id AND source='manual') OR
        EXISTS(SELECT 1 FROM plugin_metric_observation WHERE taskId=t.id) OR
        EXISTS(SELECT 1 FROM goal_task_link l WHERE l.taskId=t.id AND NOT EXISTS(
          SELECT 1 FROM goal_task_link g WHERE g.taskId=? AND g.goalId=l.goalId AND g.role=l.role)) OR
        EXISTS(SELECT 1 FROM reminder_rule r WHERE r.taskId=t.id AND NOT EXISTS(
          SELECT 1 FROM reminder_managed m WHERE m.ruleId=r.id))
      ) AS keep
      FROM task t WHERE json_extract(t.document,'$.seriesId')=?
        AND json_extract(t.document,'$.occurrenceDay')>?
        AND json_extract(t.document,'$.status')='planned'`,
        id,
        id,
        after,
      )
      .toArray();
    return rows.map(({ document, keep }) => ({ task: JSON.parse(document) as Task, keep: !!keep }));
  }

  // Two indexed queries regardless of how many habits are visible. Never
  // materialize an entire planner or generate a new occurrence on a GET.
  read(from: string, through: string, after = "", seriesId?: string) {
    const rows = this.sql
      .exec<SeriesRow>(
        `
      SELECT s.id,s.firstDay,s.template,t.document AS root,h.stoppedOn,
        (SELECT json_extract(n.document,'$.occurrenceDay') FROM task n
          WHERE json_extract(n.document,'$.seriesId')=s.id
            AND json_extract(n.document,'$.occurrenceDay')>?
            AND json_extract(n.document,'$.status')='planned'
          ORDER BY json_extract(n.document,'$.occurrenceDay') LIMIT 1) AS nextDay
      FROM planner_series s
      JOIN task t ON t.id=s.id
      LEFT JOIN habit_receipt h ON h.id=s.id
      WHERE s.id>? ${seriesId ? "AND s.id=?" : ""} AND json_extract(s.template,'$.kind')='task'
        AND json_extract(t.document,'$.kind')='task'
        AND json_extract(s.template,'$.schedule') IS NOT NULL
        AND coalesce(json_extract(s.template,'$.recurrence.afterCompletion'),0)=0
        AND coalesce(h.stoppedOn,json_extract(s.template,'$.recurrence.until'),?)>=?
      ORDER BY s.id LIMIT ?`,
        through,
        after,
        ...(seriesId ? [seriesId] : []),
        from,
        from,
        pageSize + 1,
      )
      .toArray();
    const series = rows.slice(0, pageSize).map(({ root, template, ...series }) => ({
      ...series,
      root: JSON.parse(root) as Task,
      template: JSON.parse(template) as Task,
    }));
    const occurrences = new Map<string, Task[]>();
    for (const { firstDay, root, id } of series)
      occurrences.set(id, firstDay >= from && firstDay <= through ? [root] : []);
    if (series.length) {
      const items = this.sql.exec<{ document: string }>(
        `
        SELECT document FROM task
        WHERE json_extract(document,'$.seriesId') IN (SELECT value FROM json_each(?))
          AND json_extract(document,'$.occurrenceDay') BETWEEN ? AND ?
          AND json_extract(document,'$.kind')='task'
        ORDER BY json_extract(document,'$.seriesId'),json_extract(document,'$.occurrenceDay')`,
        JSON.stringify(series.map((s) => s.id)),
        from,
        through,
      );
      for (const { document } of items) {
        const task = JSON.parse(document) as Task;
        occurrences.get(task.seriesId!)?.push(task);
      }
    }
    return {
      series,
      occurrences,
      nextCursor: rows.length > pageSize ? series[pageSize - 1].id : null,
    };
  }
}
