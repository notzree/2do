CREATE TABLE chat_model_setting (scope TEXT PRIMARY KEY, model TEXT NOT NULL);
--> statement-breakpoint
ALTER TABLE agent_turn_scope ADD COLUMN model TEXT;
