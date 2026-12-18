import {
  estimateHabitMinutes,
  type HabitMinutes,
  type HabitSample,
} from "../core/priority-history.ts";

const maxSeries = 32;
const historyDays = 56;

// Start with the selected series and their indexed occurrence dates. The
// original task owns the series and has no seriesId, so include it separately.
// Apply a raw row cap before joining any metrics. An inconsistent series with
// too many copies must not result in an estimate from a truncated sample.
const history = `
  WITH bounds AS (
    SELECT date(?, '-${historyDays} days') AS since, ? AS today,
      EXISTS(SELECT 1 FROM task_plugin_install WHERE id='fitness') AS fitness,
      EXISTS(SELECT 1 FROM task_plugin_install WHERE id='productivity') AS productivity
  ), selected AS MATERIALIZED (
    -- Keep the JSON request's affinity here. The TEXT column s.id would
    -- make SQLite scan series_items instead of seeking its JSON expression.
    SELECT requested.value AS id, s.firstDay FROM bounds b CROSS JOIN json_each(?) requested
    CROSS JOIN planner_series s ON s.id=requested.value
    WHERE (b.fitness OR b.productivity)
      AND json_extract(s.template,'$.kind')='task'
      AND json_extract(s.template,'$.schedule') IS NOT NULL
      AND coalesce(json_extract(s.template,'$.recurrence.afterCompletion'),0)=0
  ), members(seriesId,taskId) AS MATERIALIZED (
    SELECT s.id,s.id FROM selected s CROSS JOIN bounds b
      WHERE s.firstDay>=b.since AND s.firstDay<b.today
    UNION ALL
    SELECT s.id,t.id FROM selected s CROSS JOIN bounds b
      CROSS JOIN task t INDEXED BY series_items ON json_extract(t.document,'$.seriesId')=s.id
      WHERE json_extract(t.document,'$.occurrenceDay')>=b.since
        AND json_extract(t.document,'$.occurrenceDay')<b.today
    LIMIT ?
  )
  SELECT m.seriesId,m.taskId,coalesce(f.value,w.value,p.value) AS minutes
  FROM bounds b CROSS JOIN members m CROSS JOIN task t ON t.id=m.taskId
  LEFT JOIN workout_task_link l ON b.fitness AND l.taskId=m.taskId AND l.state IN ('matched','created')
  LEFT JOIN plugin_metric_observation f ON b.fitness AND f.taskId=m.taskId
    AND f.typeId='fitness.activity' AND f.sourceKey='activity'
    AND f.metricId='fitness.minutes' AND f.metricVersion=1
    AND f.day>=b.since AND f.day<b.today AND f.value>0
    AND (l.metricSource IS NULL OR l.metricSource='manual')
  LEFT JOIN connected_workout_metric w ON w.workoutId=l.workoutId
    AND w.metricId='fitness.minutes' AND w.metricVersion=1
    AND w.day>=b.since AND w.day<b.today AND w.value>0
    AND (l.metricSource='wearable' OR (l.metricSource='manual' AND NOT EXISTS(
      SELECT 1 FROM plugin_metric_observation log
      WHERE log.taskId=m.taskId AND log.typeId='fitness.activity')))
  LEFT JOIN plugin_metric_observation p ON b.productivity AND p.taskId=m.taskId
    AND p.typeId='productivity.work-session' AND p.sourceKey='work'
    AND p.metricId='productivity.minutes' AND p.metricVersion=1
    AND p.day>=b.since AND p.day<b.today AND p.value>0
  WHERE (SELECT count(*) FROM members)<=?
    AND json_extract(t.document,'$.kind')='task' AND json_extract(t.document,'$.status')!='cancelled'
    AND coalesce(f.value,w.value,p.value) IS NOT NULL
  ORDER BY coalesce(f.day,w.day,p.day) DESC,m.taskId`;

/** Read only confirmed minutes, mirroring Overview's Fitness precedence and
 * reportObservations' wearable/manual selection, including cleared overrides.
 * The input day and all future days are excluded. Missing estimates stay absent. */
export function recentHabitMinutes(
  sql: SqlStorage,
  seriesIds: readonly string[],
  day: string,
): Map<string, HabitMinutes> {
  const ids = new Set<string>();
  for (const id of seriesIds) {
    ids.add(id);
    if (ids.size === maxSeries) break;
  }
  if (!ids.size) return new Map();
  const limit = ids.size * (historyDays + 1);
  const samples = sql.exec<HabitSample>(
    history,
    day,
    day,
    JSON.stringify([...ids]),
    limit + 1,
    limit,
  );
  return estimateHabitMinutes(samples);
}
