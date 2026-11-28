CREATE TABLE `gmail_attention` (
	`id` text PRIMARY KEY NOT NULL,
	`thread` text NOT NULL,
	`item` text NOT NULL,
	`title` text NOT NULL,
	`mode` text NOT NULL,
	`due` integer,
	`sourceTime` integer NOT NULL,
	`source` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `mail_attention_due` ON `gmail_attention` (`due`);--> statement-breakpoint
CREATE INDEX `mail_attention_thread` ON `gmail_attention` (`thread`,`sourceTime`);--> statement-breakpoint
CREATE TABLE `workout_task_link` (
	`workoutId` text PRIMARY KEY NOT NULL,
	`taskId` text,
	`state` text NOT NULL,
	`revision` integer,
	`subtypeRevision` text,
	`question` text,
	`choices` text DEFAULT '{}' NOT NULL,
	`metricSource` text DEFAULT 'wearable' NOT NULL,
	`completedHere` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`workoutId`) REFERENCES `connected_workout`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workout_task_link_taskId_unique` ON `workout_task_link` (`taskId`);--> statement-breakpoint
CREATE UNIQUE INDEX `workout_task_link_question_unique` ON `workout_task_link` (`question`);