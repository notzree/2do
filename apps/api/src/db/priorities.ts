import { task, type Task } from "../interfaces/plan.ts";
import type { Priorities } from "../interfaces/priorities.ts";

// Return just live work and commitments. A date window alone would omit
// unscheduled prerequisites and overdue tasks carried forward from older weeks.
export type PriorityInput = {
  item: Task;
  supports: string | null;
  prerequisites: Task[];
  unlocks: number;
  openChildren: number;
};

export class PriorityStore {
  constructor(private readonly sql: SqlStorage) {}
  migrate() {
    this.sql.exec(`CREATE INDEX IF NOT EXISTS planner_open ON task(id)
      WHERE json_extract(document,'$.status')='planned'`);
  }
  candidates(day: string, end: string, now: number): PriorityInput[] {
    return this.sql
      .exec<{
        document: string;
        supports: string | null;
        prereqs: string;
        unlocks: number;
        openChildren: number;
      }>(
        `SELECT t.document,
      (SELECT json_extract(g.document,'$.title') FROM goal_task_link l JOIN planner_goal g ON g.id=l.goalId
        WHERE l.taskId=t.id AND NOT coalesce(json_extract(g.document,'$.manualAchievement'),0)
        AND NOT EXISTS (SELECT 1 FROM goal_task_link done JOIN task s ON s.id=done.taskId
          WHERE done.goalId=g.id AND done.role='satisfies' AND json_extract(s.document,'$.completed')=1)
        ORDER BY g.id LIMIT 1) AS supports,
      (SELECT json_group_array(json(p.document)) FROM dependency d JOIN task p ON p.id=d.prerequisite
        WHERE d.dependent=t.id AND json_extract(p.document,'$.completed')=0) AS prereqs,
      (SELECT count(*) FROM dependency d JOIN task next ON next.id=d.dependent
        WHERE d.prerequisite=t.id AND json_extract(next.document,'$.status')='planned') AS unlocks,
      (SELECT count(*) FROM task child WHERE child.parentId=t.id AND json_extract(child.document,'$.status')='planned') AS openChildren
      FROM task t INDEXED BY planner_open
      WHERE json_extract(t.document,'$.status')='planned'
        AND (json_extract(t.document,'$.kind')='task' OR julianday(json_extract(t.document,'$.schedule.end')) > julianday(?))
        AND coalesce(json_extract(t.document,'$.schedule.date'),json_extract(t.document,'$.currentDay'),?) <= ?
        AND coalesce(julianday(json_extract(t.document,'$.schedule.start')),0) < julianday(?)
        AND (json_extract(t.document,'$.kind')='event' OR
          (json_extract(t.document,'$.seriesId') IS NULL AND json_extract(t.document,'$.recurrence') IS NULL) OR
          coalesce(json_extract(t.document,'$.schedule.date'),json_extract(t.document,'$.currentDay'),?) >= ?)
      ORDER BY t.id`,
        new Date(now).toISOString(),
        day,
        day,
        end,
        day,
        day,
      )
      .toArray()
      .map(({ document, supports, prereqs, unlocks, openChildren }) => ({
        item: task.parse(JSON.parse(document)),
        supports,
        prerequisites: task.array().parse(JSON.parse(prereqs)),
        unlocks,
        openChildren,
      }));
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
