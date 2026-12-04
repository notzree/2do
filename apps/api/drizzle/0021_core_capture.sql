CREATE TABLE `__new_task_classification` (
	`jobId` integer PRIMARY KEY NOT NULL,
	`taskId` text,
	`goalId` text,
	`capture` text,
	`token` text NOT NULL,
	`rawInput` text,
	`due` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`taskId`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`goalId`) REFERENCES `planner_goal`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "classification_owner" CHECK(("__new_task_classification"."taskId" IS NULL) <> ("__new_task_classification"."goalId" IS NULL))
);
--> statement-breakpoint
INSERT INTO `__new_task_classification` ("jobId", "taskId", "token", "rawInput", "due", "attempts")
SELECT rowid, "taskId", "token", "rawInput", "due", "attempts" FROM `task_classification`;--> statement-breakpoint
DROP TABLE `task_classification`;--> statement-breakpoint
ALTER TABLE `__new_task_classification` RENAME TO `task_classification`;--> statement-breakpoint
CREATE UNIQUE INDEX `task_classification_taskId_unique` ON `task_classification` (`taskId`);--> statement-breakpoint
CREATE UNIQUE INDEX `task_classification_goalId_unique` ON `task_classification` (`goalId`);--> statement-breakpoint
CREATE INDEX `task_classification_due` ON `task_classification` (`due`);