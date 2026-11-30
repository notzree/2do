CREATE TABLE `notebook_item_target` (
	`target` text NOT NULL,
	`item` text NOT NULL,
	PRIMARY KEY(`target`, `item`)
);
--> statement-breakpoint
CREATE INDEX `comment_targets_by_item` ON `notebook_item_target` (`item`);--> statement-breakpoint
ALTER TABLE `side_chat` ADD `comment` text;--> statement-breakpoint
CREATE INDEX side_comment_task ON side_chat(json_extract(comment,'$.taskId'));
--> statement-breakpoint
ALTER TABLE agent_item_link ADD COLUMN ownsComment INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE UNIQUE INDEX notebook_item_owner ON agent_item_link(item) WHERE ownsComment=1;
--> statement-breakpoint
CREATE VIEW notebook_item_chat AS
SELECT i.id AS item,coalesce(l.chat,s.id) AS chat FROM agent_inbox i
LEFT JOIN agent_item_link l ON l.item=i.id AND l.ownsComment=1
LEFT JOIN side_chat s ON i.document->>'$.conversation' LIKE 'side:%'
 AND s.id=substr(i.document->>'$.conversation',6,36) AND s.comment IS NOT NULL;
--> statement-breakpoint
-- Read typed operation targets and the saved destination day of newly proposed tasks.
-- The same projection indexes old records and future proposals, including legacy time review.
CREATE VIEW notebook_proposal_targets AS
SELECT id AS item, json_extract(document,'$.taskId') AS target FROM agent_inbox WHERE kind='proposal' AND json_type(document,'$.taskId')='text'
UNION ALL
SELECT i.id, j.key FROM agent_inbox i, json_each(i.document,'$.taskTitles') j WHERE i.kind='proposal'
UNION ALL
SELECT i.id, substr(c.value->>'$.field',6,36) FROM agent_inbox i,json_each(i.document,'$.changes') c
 WHERE i.kind='proposal' AND c.value->>'$.field' LIKE 'task %'
UNION ALL
SELECT i.id, c.value->>'$.after.currentDay' FROM agent_inbox i,json_each(i.document,'$.changes') c
 WHERE i.kind='proposal' AND c.value->>'$.field' LIKE 'task %' AND json_type(c.value,'$.before')='null' AND json_type(c.value,'$.after.currentDay')='text'
UNION ALL
SELECT i.id, CASE s.value->>'$.operation'
 WHEN 'proposeTime' THEN s.value->>'$.args.requestBody.taskId'
 ELSE s.value->>'$.args.id' END
FROM agent_inbox i, json_each(coalesce(i.document->'$.command.steps',json_array(i.document->'$.command'))) s
WHERE i.kind='proposal' AND s.value->>'$.operation' IN ('runPluginAction','writeTaskSubtype','updateTask','deleteTask','proposeTime','classifyTask','setTaskPromptSkipped');
--> statement-breakpoint
INSERT OR IGNORE INTO notebook_item_target(target,item)
SELECT target,item FROM notebook_proposal_targets WHERE target IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER notebook_proposal_insert AFTER INSERT ON agent_inbox WHEN NEW.kind='proposal' BEGIN
 INSERT OR IGNORE INTO notebook_item_target(target,item)
 SELECT target,item FROM notebook_proposal_targets WHERE item=NEW.id AND target IS NOT NULL;
END;
