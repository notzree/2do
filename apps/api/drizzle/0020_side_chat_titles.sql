CREATE TABLE `chat_title_job` (
	`chat` text PRIMARY KEY NOT NULL,
	`opening` text NOT NULL,
	`due` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`chat`) REFERENCES `side_chat`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `chat_title_due` ON `chat_title_job` (`due`);