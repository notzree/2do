UPDATE plan_head SET revision = revision + 1
WHERE EXISTS (SELECT 1 FROM task WHERE json_extract(document, '$.kind') = 'milestone')
   OR EXISTS (SELECT 1 FROM task_subtype WHERE typeId = 'productivity.deadline' AND document IS NOT NULL);
--> statement-breakpoint
-- A milestone used as a checkable outcome keeps its task identity and completion.
UPDATE task SET document = json_set(document, '$.kind',
  CASE WHEN json_extract(document, '$.completed') = 1
    OR EXISTS (SELECT 1 FROM goal_task_link WHERE taskId = task.id)
    OR EXISTS (SELECT 1 FROM task_subtype WHERE taskId = task.id AND document IS NOT NULL)
    THEN 'task' ELSE 'event' END,
  '$.revision', (SELECT revision FROM plan_head))
WHERE json_extract(document, '$.kind') = 'milestone';
--> statement-breakpoint
CREATE TABLE deadline_migration (taskId TEXT PRIMARY KEY, eventId TEXT NOT NULL UNIQUE);
--> statement-breakpoint
INSERT INTO deadline_migration
SELECT s.taskId, lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2)
  || '-8' || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))
FROM task_subtype s JOIN task t ON t.id = s.taskId
WHERE s.typeId = 'productivity.deadline' AND s.document IS NOT NULL
  AND json_extract(t.document, '$.kind') = 'task'
  AND (s.source = 'manual' OR s.classifiedTitle = json_extract(t.document, '$.title'));
--> statement-breakpoint
INSERT INTO task(id, document)
SELECT m.eventId, json_object('id', m.eventId, 'kind', 'event', 'title', json_extract(t.document, '$.title'),
  'createdDate', coalesce(json_extract(t.document, '$.createdDate'),date('now')),
  'due', json_extract(t.document, '$.due'), 'currentDay', NULL, 'schedule', NULL, 'parentId', NULL,
  'completed', json('false'), 'durationMinutes', NULL, 'revision', (SELECT revision FROM plan_head))
FROM deadline_migration m JOIN task t ON t.id = m.taskId;
--> statement-breakpoint
UPDATE task SET document = json_set(document, '$.deadlineEventId',
  (SELECT eventId FROM deadline_migration WHERE taskId = task.id), '$.revision', (SELECT revision FROM plan_head))
WHERE id IN (SELECT taskId FROM deadline_migration);
--> statement-breakpoint
UPDATE task_subtype SET taskId = (SELECT eventId FROM deadline_migration WHERE taskId = task_subtype.taskId),
  source = 'manual', classifiedTitle = NULL
WHERE typeId = 'productivity.deadline' AND taskId IN (SELECT taskId FROM deadline_migration);
--> statement-breakpoint
DROP TABLE deadline_migration;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS task_deadline_event ON task(json_extract(document, '$.deadlineEventId'));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS goal_result (
  goalId TEXT NOT NULL REFERENCES planner_goal(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  day TEXT NOT NULL,
  value REAL NOT NULL,
  taskId TEXT REFERENCES task(id) ON DELETE SET NULL,
  PRIMARY KEY(goalId, id)
);
