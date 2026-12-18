import { task } from "../interfaces/plan.ts";

// The overview needs no graph traversal. Reuse the notebook date index for
// schedules and carryover, and retain current task links on historical records.
export function overviewTasks(
  sql: SqlStorage,
  from: string,
  to: string,
  start: number,
  end: number,
) {
  const rows = sql.exec<{ document: string }>(
    `
    WITH scheduled(id) AS (
      SELECT taskId FROM planner_date WHERE kind IN ('day','clock','day-span','clock-span')
        AND first >= julianday(?) - 2 AND first < julianday(?) + 2
      UNION SELECT taskId FROM planner_completion WHERE at >= ? AND at < ?
      UNION SELECT taskId FROM planner_deadline_outcome WHERE cutoff >= ? AND cutoff <= ?
      UNION SELECT id FROM task INDEXED BY overview_tag_created
        WHERE json_array_length(document,'$.tags')>0 AND json_extract(document,'$.createdDate')>=?
          AND json_extract(document,'$.createdDate')<?
    ), relevant(id) AS (
      SELECT id FROM scheduled
      UNION SELECT taskId FROM plugin_metric_observation WHERE day >= ? AND day < ?
      UNION SELECT l.taskId FROM workout_task_link l JOIN connected_workout w ON w.id=l.workoutId
        WHERE w.day >= ? AND w.day < ?
    )
    SELECT t.document FROM relevant CROSS JOIN task t ON t.id=relevant.id`,
    from,
    to,
    start,
    end,
    start,
    end,
    from,
    to,
    from,
    to,
    from,
    to,
  );
  return Array.from(rows, (row) => task.parse(JSON.parse(row.document)));
}
