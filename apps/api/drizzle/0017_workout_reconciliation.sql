CREATE TABLE `pending_workout` (
	`account` text NOT NULL,
	`scan` text NOT NULL,
	`id` text NOT NULL,
	`record` text NOT NULL,
	PRIMARY KEY(`account`, `scan`, `id`)
);
