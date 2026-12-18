import { task, type Edge } from "../interfaces/plan.ts";

// A day page can reference tasks scheduled elsewhere. The other placement sources
// live in task JSON, including lists of pinned sessions and past carryover days.
// Index those on writes so opening a week needn't parse the whole task history.
const backlog = `json_extract(document, '$.kind') = 'task'
  AND json_extract(document, '$.status') = 'planned'
  AND json_extract(document, '$.schedule') IS NULL
  AND json_extract(document, '$.currentDay') IS NULL
  AND coalesce(json_array_length(document, '$.workSessions'), 0) = 0`;

function indexDates(source: string) {
  return `INSERT INTO planner_date(taskId, kind, first, last)
    WITH source(id, document) AS (${source}), dates(id, kind, start, finish) AS (
      SELECT id, 'day', coalesce(json_extract(document, '$.schedule.date'),
          CASE WHEN json_extract(document, '$.schedule') IS NULL THEN json_extract(document, '$.currentDay') END),
        json_extract(document, '$.schedule.endDateExclusive') FROM source
      UNION ALL SELECT id, CASE WHEN json_extract(document, '$.due.type') = 'time' THEN 'clock' ELSE 'day' END,
        coalesce(json_extract(document, '$.due.at'), json_extract(document, '$.due.date')), NULL FROM source
      UNION ALL SELECT source.id, 'day', day.value, NULL FROM source, json_each(document, '$.carriedFrom') day
      UNION ALL SELECT id, 'clock', json_extract(document, '$.schedule.start'), json_extract(document, '$.schedule.end') FROM source
      UNION ALL SELECT source.id, 'clock', json_extract(session.value, '$.start'), json_extract(session.value, '$.end')
        FROM source, json_each(document, '$.workSessions') session
    )
    SELECT id, CASE WHEN julianday(finish) - julianday(start) > 1 THEN kind || '-span' ELSE kind END,
      julianday(start), julianday(finish) FROM dates WHERE start IS NOT NULL;`;
}

// Short intervals can overlap from the day before the window. Put longer
// intervals in their own index prefix so we don't scan every earlier day.
const inWindow = (kind: "day" | "clock") => `
  SELECT taskId FROM planner_date WHERE kind = '${kind}'
    AND first >= julianday(?) - 1 AND first < julianday(?) AND coalesce(last > julianday(?), first >= julianday(?))
  UNION SELECT taskId FROM planner_date WHERE kind = '${kind}-span'
    AND first < julianday(?) AND last > julianday(?)`;
const bounds = (from: string, to: string) => [from, to, from, from, to, from];

// CROSS JOIN keeps the small related set on the outside of the lookup. SQLite
// otherwise may scan every task in ID order to satisfy the final ORDER BY.
const windowSql = `WITH RECURSIVE
  refs(id, kind) AS (
    SELECT json_extract(node.value,'$.attrs.id'), json_extract(node.value,'$.type')
    FROM day_page AS p, json_each(p.document,'$.content') AS node WHERE p.day >= ? AND p.day < ?
      AND json_extract(node.value,'$.type') IN ('taskRef','graphRef')
  ),
  visible(id) AS (SELECT id FROM refs UNION ${inWindow("day")} UNION ${inWindow("clock")}),
  outline(id) AS (
    SELECT id FROM visible
    UNION SELECT t.id FROM outline JOIN task AS t ON t.parentId = outline.id
  ),
  graphs(id) AS (
    SELECT id FROM refs WHERE kind = 'graphRef'
    UNION SELECT d.dependent FROM graphs JOIN dependency d ON d.prerequisite = graphs.id
  ),
  related(id) AS (
    SELECT id FROM outline UNION SELECT id FROM graphs
    UNION SELECT t.parentId FROM related JOIN task t ON t.id = related.id WHERE t.parentId IS NOT NULL
    UNION SELECT d.prerequisite FROM related JOIN dependency d ON d.dependent = related.id
  )
  SELECT t.document, (SELECT json_group_array(prerequisite) FROM dependency WHERE dependent = t.id) AS prerequisites
  FROM related CROSS JOIN task t ON t.id = related.id ORDER BY t.id`;

export class PlanWindowStore {
  constructor(private readonly sql: SqlStorage) {}

  // Called in a synchronous transaction. Existing planners backfill once,
  // and every writer (including imports and rehearsed agent edits) participates.
  migrate() {
    if (
      this.sql
        .exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='planner_date'")
        .toArray().length
    )
      return;
    this.sql.exec(`
      CREATE TABLE planner_date(taskId TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, first REAL NOT NULL, last REAL);
      CREATE INDEX planner_date_task ON planner_date(taskId);
      CREATE INDEX planner_date_lookup ON planner_date(kind, first, last, taskId);
      CREATE INDEX planner_backlog ON task(id) WHERE ${backlog};
      ${indexDates("SELECT id, document FROM task")}
      CREATE TRIGGER planner_date_insert AFTER INSERT ON task BEGIN
        ${indexDates("SELECT NEW.id, NEW.document")}
      END;
      CREATE TRIGGER planner_date_update AFTER UPDATE OF document ON task BEGIN
        DELETE FROM planner_date WHERE taskId = OLD.id;
        ${indexDates("SELECT NEW.id, NEW.document")}
      END;
    `);
  }

  hasSeries() {
    return !!this.sql.exec("SELECT 1 FROM planner_series LIMIT 1").toArray().length;
  }

  read(from: string, to: string, start: string, end: string) {
    const rows = this.sql.exec<{ document: string; prerequisites: string }>(
      windowSql,
      from,
      to,
      ...bounds(from, to),
      ...bounds(start, end),
    );
    const edges: Edge[] = [];
    const tasks = [];
    for (const row of rows) {
      const item = task.parse(JSON.parse(row.document));
      tasks.push(item);
      for (const id of JSON.parse(row.prerequisites)) edges.push({ from: id, to: item.id });
    }
    edges.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
    const count = this.sql.exec<{ count: number }>(
      `SELECT count(*) AS count FROM task INDEXED BY planner_backlog WHERE ${backlog}`,
    );
    const backlogCount = count.one().count;
    return { tasks, edges, backlogCount, rowsRead: rows.rowsRead + count.rowsRead };
  }
}
