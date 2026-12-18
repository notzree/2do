CREATE TABLE `task_tag` (
	`taskId` text NOT NULL,
	`normalized` text NOT NULL,
	`label` text NOT NULL,
	`inferred` integer NOT NULL,
	PRIMARY KEY(`taskId`, `normalized`),
	FOREIGN KEY (`taskId`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_tag_lookup` ON `task_tag` (`normalized`,`taskId`);