import { task, type Task } from "../interfaces/plan.ts";
import type { Priorities, PriorityArea } from "../interfaces/priorities.ts";
import type { PriorityProfile } from "../core/priority-preferences.ts";
import type { HabitMinutes } from "../core/priority-history.ts";
import { recentHabitMinutes } from "./priority-history.ts";

// Read open work and two local days of commitments. An ordinary date window
// would omit unscheduled prerequisites and older overdue work.
export type PriorityInput = {
  item: Task;
  supports: string | null;
  goals?: PriorityArea[];
  prerequisites: Task[];
  openChildren: number;
  history?: HabitMinutes;
};

export class PriorityStore {
  constructor(private readonly sql: SqlStorage) {}
  migrate() {
    this.sql.exec(`CREATE INDEX IF NOT EXISTS planner_open ON task(id)
      WHERE json_extract(document,'$.status')='planned'`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS priority_satisfies ON goal_task_link(goalId,taskId)
      WHERE role='satisfies'`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS priority_measured ON planner_goal(id)
      WHERE json_extract(document,'$.measurement') IS NOT NULL`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS priority_profile(
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), document TEXT NOT NULL)`);
  }

  profile(): PriorityProfile | undefined {
    const row = this.sql
      .exec<{ document: string }>("SELECT document FROM priority_profile WHERE singleton=1")
      .toArray()[0];
    return row && JSON.parse(row.document);
  }

  saveProfile(next: PriorityProfile) {
    // A single conditional write. Even a replay from another tab cannot count twice.
    const result = this.sql.exec(
      `INSERT INTO priority_profile VALUES(1, ?)
      ON CONFLICT(singleton) DO UPDATE SET document=excluded.document
        WHERE json_extract(priority_profile.document,'$.revision')=?`,
      JSON.stringify(next),
      next.revision - 1,
    );
    return result.rowsWritten === 1;
  }

  candidates(day: string, tomorrow: string, end: string, now: number): PriorityInput[] {
    const rows = this.sql
      .exec<{
        document: string;
        goals: string;
        prereqs: string;
        openChildren: number;
      }>(
        `WITH met AS MATERIALIZED (
        SELECT g.id FROM planner_goal g INDEXED BY priority_measured
          WHERE json_extract(g.document,'$.measurement') IS NOT NULL AND
            (SELECT count(*) FROM goal_result r WHERE r.goalId=g.id AND r.day<=? AND
              CASE json_extract(g.document,'$.measurement.comparison')
                WHEN 'atLeast' THEN r.value>=json_extract(g.document,'$.measurement.target')
                ELSE r.value<=json_extract(g.document,'$.measurement.target') END
            ) >= json_extract(g.document,'$.measurement.samples')
      )
      SELECT json_remove(t.document,'$.description','$.rawInput') AS document,
      (SELECT json_group_array(json_object('id','goal:' || g.id,'label',json_extract(g.document,'$.title')))
        FROM goal_task_link l JOIN planner_goal g ON g.id=l.goalId
        WHERE l.taskId=t.id AND NOT coalesce(json_extract(g.document,'$.manualAchievement'),0)
        AND NOT EXISTS (SELECT 1 FROM goal_task_link done JOIN task s ON s.id=done.taskId
          WHERE done.goalId=g.id AND done.role='satisfies' AND json_extract(s.document,'$.completed')=1)
        AND g.id NOT IN (SELECT id FROM met)
      ) AS goals,
      (SELECT json_group_array(json_remove(p.document,'$.description','$.rawInput')) FROM dependency d JOIN task p ON p.id=d.prerequisite
        WHERE d.dependent=t.id AND json_extract(p.document,'$.completed')=0) AS prereqs,
      (SELECT count(*) FROM task child WHERE child.parentId=t.id AND json_extract(child.document,'$.status')='planned') AS openChildren
      FROM task t INDEXED BY planner_open
      WHERE json_extract(t.document,'$.status')='planned'
        AND (json_extract(t.document,'$.kind')='task'
          OR julianday(json_extract(t.document,'$.schedule.end')) > julianday(?)
          OR coalesce(json_extract(t.document,'$.schedule.endDateExclusive') > ?,
            json_extract(t.document,'$.schedule.date') >= ?))
        AND coalesce(json_extract(t.document,'$.schedule.date'),json_extract(t.document,'$.currentDay'),?) <= ?
        AND coalesce(julianday(json_extract(t.document,'$.schedule.start')),0) < julianday(?)
        AND (json_extract(t.document,'$.kind')='event' OR
          (json_extract(t.document,'$.seriesId') IS NULL AND json_extract(t.document,'$.recurrence') IS NULL) OR
          coalesce(json_extract(t.document,'$.schedule.date'),json_extract(t.document,'$.currentDay'),?) >= ?
          OR julianday(json_extract(t.document,'$.schedule.end')) > julianday(?)
          OR (json_array_length(t.document,'$.workSessions')>0 AND EXISTS(
            SELECT 1 FROM json_each(t.document,'$.workSessions') b
            WHERE julianday(json_extract(b.value,'$.end')) > julianday(?))))
      ORDER BY t.id`,
        day,
        new Date(now).toISOString(),
        day,
        day,
        day,
        tomorrow,
        end,
        day,
        day,
        new Date(now).toISOString(),
        new Date(now).toISOString(),
      )
      .toArray();
    const inputs: PriorityInput[] = rows.map((row) => {
      const goals = (JSON.parse(row.goals) as PriorityArea[]).sort((a, b) =>
        a.id.localeCompare(b.id),
      );
      return {
        item: task.parse(JSON.parse(row.document)),
        goals,
        supports: goals[0]?.label ?? null,
        prerequisites: task.array().parse(JSON.parse(row.prereqs)),
        openChildren: row.openChildren,
      };
    });
    const series = (item: Task) => item.seriesId ?? (item.recurrence ? item.id : null);
    const ids = inputs.flatMap(({ item }) => {
      const id = series(item);
      return id && item.kind === "task" && item.schedule && !item.recurrence?.afterCompletion
        ? [id]
        : [];
    });
    if (ids.length) {
      const history = recentHabitMinutes(this.sql, ids, day);
      for (const input of inputs) {
        const id = series(input.item);
        if (id) input.history = history.get(id);
      }
    }
    return inputs;
  }

  // No bodies, addresses, draft contents or external actions on this surface.
  mail(now: number): Priorities["mail"] {
    return this.sql
      .exec<Priorities["mail"][number]>(
        `SELECT i.id,
      json_extract(i.document, '$.title') AS title, i.kind, i.createdAt
      FROM agent_inbox i WHERE i.status='pending' AND i.archived=0
      AND json_extract(i.document,'$.emailMeta') IS NOT NULL
      AND (i.due IS NULL OR i.due>?)
      ORDER BY i.sequence DESC LIMIT 3`,
        now,
      )
      .toArray();
  }
}
