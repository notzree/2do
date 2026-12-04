// All tables live in the planner's SQLite database so task changes, inbox publication,
// the push outbox and the shared alarm can commit in the same storage transaction.
export function migrateReminders(sql: SqlStorage) {
  const hasReceipts =
    sql
      .exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reminder_occurrence'")
      .toArray().length > 0;
  sql.exec(`CREATE TABLE IF NOT EXISTS reminder_rule (
		id TEXT PRIMARY KEY, taskId TEXT REFERENCES task(id) ON DELETE CASCADE, kind TEXT NOT NULL,
		document TEXT NOT NULL, generation TEXT NOT NULL, scanAfter TEXT
	);
	CREATE TABLE IF NOT EXISTS reminder_managed(taskId TEXT PRIMARY KEY REFERENCES task(id) ON DELETE CASCADE,ruleId TEXT UNIQUE NOT NULL REFERENCES reminder_rule(id) ON DELETE CASCADE);
  CREATE INDEX IF NOT EXISTS reminder_rule_task ON reminder_rule(taskId);
	CREATE INDEX IF NOT EXISTS reminder_rule_kind ON reminder_rule(kind);
	CREATE TABLE IF NOT EXISTS reminder_slot (
		ruleId TEXT NOT NULL REFERENCES reminder_rule(id) ON DELETE CASCADE,
		slot TEXT NOT NULL, taskId TEXT REFERENCES task(id) ON DELETE CASCADE,
		anchor INTEGER NOT NULL, due INTEGER, PRIMARY KEY (ruleId,slot)
	);
	CREATE INDEX IF NOT EXISTS reminder_slot_due ON reminder_slot(due);
	CREATE INDEX IF NOT EXISTS reminder_slot_task ON reminder_slot(taskId);
	CREATE TABLE IF NOT EXISTS reminder_routine_owner (
    ruleId TEXT PRIMARY KEY REFERENCES reminder_rule(id) ON DELETE CASCADE, owner TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS reminder_routine_run (
    id TEXT PRIMARY KEY, ruleId TEXT REFERENCES reminder_rule(id) ON DELETE CASCADE,
    anchor INTEGER NOT NULL, expires INTEGER NOT NULL, due INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
    day TEXT NOT NULL, zone TEXT NOT NULL, handling TEXT, input TEXT, owner TEXT, decision TEXT, failure TEXT, UNIQUE(ruleId,anchor)
  );
  CREATE TABLE IF NOT EXISTS gmail_routine_rule (
    ruleId TEXT PRIMARY KEY REFERENCES reminder_rule(id) ON DELETE CASCADE, activeSince INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS gmail_routine_event (
    sequence INTEGER PRIMARY KEY, runId TEXT UNIQUE NOT NULL, ruleId TEXT NOT NULL REFERENCES gmail_routine_rule(ruleId) ON DELETE CASCADE,
    evidence TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS reminder_routine_run_due ON reminder_routine_run(due);
  CREATE TABLE IF NOT EXISTS reminder_brief (
		id TEXT PRIMARY KEY, ruleId TEXT NOT NULL REFERENCES reminder_rule(id) ON DELETE CASCADE,
		snapshot TEXT NOT NULL, anchor INTEGER NOT NULL, due INTEGER NOT NULL, deadline INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS reminder_brief_due ON reminder_brief(due);
	CREATE TABLE IF NOT EXISTS reminder_notice (
		id TEXT PRIMARY KEY, ruleId TEXT NOT NULL REFERENCES reminder_rule(id) ON DELETE CASCADE,
		taskId TEXT REFERENCES task(id) ON DELETE CASCADE, generation TEXT NOT NULL, anchor INTEGER NOT NULL,
		expires INTEGER NOT NULL, created INTEGER NOT NULL, snooze INTEGER, action TEXT, title TEXT NOT NULL, body TEXT NOT NULL
	);
	CREATE INDEX IF NOT EXISTS reminder_notice_snooze ON reminder_notice(snooze);
	CREATE INDEX IF NOT EXISTS reminder_notice_rule ON reminder_notice(ruleId);
	CREATE INDEX IF NOT EXISTS reminder_notice_task ON reminder_notice(taskId);
	CREATE TABLE IF NOT EXISTS reminder_occurrence (
		ruleId TEXT NOT NULL, slot TEXT NOT NULL, anchor INTEGER NOT NULL, source TEXT NOT NULL, expires INTEGER NOT NULL,
		PRIMARY KEY(ruleId,slot,anchor,source)
	);
	CREATE INDEX IF NOT EXISTS reminder_occurrence_expires ON reminder_occurrence(expires);
	CREATE TABLE IF NOT EXISTS reminder_device (id TEXT PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE, document TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS reminder_push (
		noticeId TEXT NOT NULL REFERENCES reminder_notice(id) ON DELETE CASCADE,
		deviceId TEXT NOT NULL REFERENCES reminder_device(id) ON DELETE CASCADE,
		due INTEGER NOT NULL, attempt INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(noticeId,deviceId)
	);
	CREATE INDEX IF NOT EXISTS reminder_push_due ON reminder_push(due); CREATE TABLE IF NOT EXISTS workspace_push(noticeId TEXT NOT NULL,deviceId TEXT NOT NULL REFERENCES reminder_device(id) ON DELETE CASCADE,due INTEGER NOT NULL,attempt INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(noticeId,deviceId)); CREATE INDEX IF NOT EXISTS workspace_push_due ON workspace_push(due)`);
  // Keep existing Gmail receipt IDs stable while isolating provider grants.
  sql.exec(`CREATE TABLE IF NOT EXISTS email_receipt_source (
    receipt TEXT PRIMARY KEY REFERENCES gmail_attention(id) ON DELETE CASCADE,
    provider TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS email_receipt_provider ON email_receipt_source(provider)`);
  const columns = sql.exec<{name:string}>("PRAGMA table_info(gmail_routine_event)").toArray();
  if (!columns.some(c => c.name === "round"))
    sql.exec("ALTER TABLE gmail_routine_event ADD COLUMN round INTEGER NOT NULL DEFAULT 0");
  if (!columns.some(c => c.name === "published"))
    sql.exec("ALTER TABLE gmail_routine_event ADD COLUMN published INTEGER NOT NULL DEFAULT 0");
  if (!sql.exec<{name:string}>("PRAGMA table_info(gmail_routine_rule)").toArray().some(c => c.name === "eventKind"))
    sql.exec("ALTER TABLE gmail_routine_rule ADD COLUMN eventKind TEXT NOT NULL DEFAULT 'email.received'");
  if (!sql.exec<{name:string}>("PRAGMA table_info(reminder_routine_run)").toArray().some(c => c.name === "handling"))
    sql.exec("ALTER TABLE reminder_routine_run ADD COLUMN handling TEXT");
  // Earlier versions required every run to reference a user-created reminder.
  // Rebuild only that constraint. The enclosing storage transaction preserves
  // active IDs, admission keys, retry times and foreign-key cascades on upgrade.
  if (sql.exec<{name:string} & {notnull:number}>("PRAGMA table_info(reminder_routine_run)").toArray()
      .some(column => column.name === "ruleId" && column.notnull === 1)) {
    sql.exec(`CREATE TABLE routine_run_upgrade (
      id TEXT PRIMARY KEY, ruleId TEXT REFERENCES reminder_rule(id) ON DELETE CASCADE,
      anchor INTEGER NOT NULL, expires INTEGER NOT NULL, due INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
      day TEXT NOT NULL, zone TEXT NOT NULL, handling TEXT, input TEXT, owner TEXT, decision TEXT, failure TEXT, UNIQUE(ruleId,anchor)
    );
    INSERT INTO routine_run_upgrade(id,ruleId,anchor,expires,due,attempts,day,zone,handling)
      SELECT id,ruleId,anchor,expires,due,attempts,day,zone,CASE WHEN attempts>0 THEN coalesce(handling,'') ELSE handling END FROM reminder_routine_run;
    DROP TABLE reminder_routine_run;
    ALTER TABLE routine_run_upgrade RENAME TO reminder_routine_run;
    CREATE INDEX reminder_routine_run_due ON reminder_routine_run(due)`);
  }
  sql.exec(`CREATE VIEW IF NOT EXISTS routine_run_context AS
    SELECT u.*, coalesce(json_extract(u.input,'$.kind'),b.eventKind,'schedule.fired') AS eventKind, e.evidence, coalesce(e.round,0) AS round
    FROM reminder_routine_run u LEFT JOIN gmail_routine_rule b ON b.ruleId=u.ruleId
    LEFT JOIN gmail_routine_event e ON e.runId=u.id`);
  // Existing delivered notices may predate the independent occurrence ledger. Seed
  // once while the object is initializing so an upgrade preserves those deliveries.
  if (!hasReceipts)
    sql.exec(`INSERT OR IGNORE INTO reminder_occurrence(ruleId,slot,anchor,source,expires)
    SELECT ruleId,coalesce(taskId,''),anchor,'',max(expires) FROM reminder_notice GROUP BY ruleId,taskId,anchor`);
}
