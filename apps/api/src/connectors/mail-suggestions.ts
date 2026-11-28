import type { ReceivedEmail } from "../interfaces/connectors.ts";
import { invalidGoogleGrant } from "./auth.ts";

import type { MailDecision } from "./mail-triage.ts";
type SavedTriage = { id: string; since: number; receivedAt: number; decision: MailDecision };
// Enqueue only IDs. Once analyzed, freeze the decision until the planner acknowledges delivery.
export class MailSuggestions {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS gmail_suggestion_job (
      id TEXT PRIMARY KEY, threadId TEXT, due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
    )`);
    if (
      !sql
        .exec<{ name: string }>("PRAGMA table_info(gmail_suggestion_job)")
        .toArray()
        .some((c) => c.name === "result")
    )
      sql.exec("ALTER TABLE gmail_suggestion_job ADD COLUMN result TEXT");
    sql.exec("CREATE INDEX IF NOT EXISTS gmail_suggestion_due ON gmail_suggestion_job(due, id)");
  }

  enqueue(message: ReceivedEmail, now: number) {
    this.sql.exec(
      "INSERT OR IGNORE INTO gmail_suggestion_job(id, threadId, due) VALUES (?, ?, ?)",
      message.id,
      message.threadId ?? null,
      now,
    );
  }

  result(messageId: string): SavedTriage | undefined {
    const result = this.sql
      .exec<{ result: string | null }>(
        "SELECT result FROM gmail_suggestion_job WHERE id=?",
        messageId,
      )
      .toArray()[0]?.result;
    return result ? JSON.parse(result) : undefined;
  }
  saveResult(messageId: string, decision: SavedTriage) {
    this.sql.exec(
      "UPDATE gmail_suggestion_job SET result=? WHERE id=?",
      JSON.stringify(decision),
      messageId,
    );
  }

  clear() {
    this.sql.exec("DELETE FROM gmail_suggestion_job");
  }

  nextDue() {
    return this.sql
      .exec<{ due: number }>("SELECT due FROM gmail_suggestion_job ORDER BY due, id LIMIT 1")
      .toArray()[0]?.due;
  }

  async processOne(now: number, process: (message: ReceivedEmail) => Promise<void>) {
    const [job] = this.sql
      .exec<{ id: string; threadId: string | null; attempts: number }>(
        "SELECT id, threadId, attempts FROM gmail_suggestion_job WHERE due <= ? ORDER BY due, id LIMIT 1",
        now,
      )
      .toArray();
    if (!job) return;
    try {
      await process({ id: job.id, threadId: job.threadId ?? undefined });
    } catch (error) {
      if (invalidGoogleGrant(error)) throw error;
      // Keep the original idempotency key even if the proposal was published before a lost response.
      const delay = Math.min(3_600_000, 30_000 * 2 ** Math.min(job.attempts, 7));
      this.sql.exec(
        "UPDATE gmail_suggestion_job SET attempts = attempts + 1, due = ? WHERE id = ?",
        now + delay,
        job.id,
      );
      return;
    }
    this.sql.exec("DELETE FROM gmail_suggestion_job WHERE id = ?", job.id);
  }
}
