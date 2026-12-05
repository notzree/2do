CREATE TABLE `plugin_field_option` (
	`typeId` text NOT NULL,
	`fieldPath` text NOT NULL,
	`normalized` text NOT NULL,
	`label` text NOT NULL,
	PRIMARY KEY(`typeId`, `fieldPath`, `normalized`)
);
--> statement-breakpoint
CREATE TABLE `plugin_setting` (
	`pluginId` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	PRIMARY KEY(`pluginId`, `key`)
);
