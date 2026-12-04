import { WorkersAiError } from "../workers-ai.ts";
import type { ReceivedEmail } from "../interfaces/connectors.ts";
import { invalidGoogleGrant } from "./auth.ts";

import type { MailDecision } from "../agents/email-triage.ts";
type SavedTriage = { subject?: string; matches?: import("../interfaces/incoming-email.ts").EmailRuleMatch[]; id: string; since: number; receivedAt: number; decision: MailDecision };
// An outbox of recorded arrivals. Older queued entries may already contain a frozen decision.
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
    if (!sql.exec<{name:string}>("PRAGMA table_info(gmail_suggestion_job)").toArray().some(c => c.name === "quota"))
      sql.exec("ALTER TABLE gmail_suggestion_job ADD COLUMN quota INTEGER NOT NULL DEFAULT 0");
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
  clear() {
    this.sql.exec("DELETE FROM gmail_suggestion_job");
  }

  retryStatus() {
    const {pending, at, quota} = this.sql.exec<{pending:number; at:number|null; quota:number|null}>(
      "SELECT count(*) pending, min(due) at, max(quota) quota FROM gmail_suggestion_job WHERE attempts>0",
    ).one();
    return at === null ? undefined : { pending, at, quota: !!quota };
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
      const attempts = job.attempts + 1;
      const quota = error instanceof WorkersAiError && error.dailyQuotaExceeded;
      if (!quota && attempts >= 8) {
        console.warn({event:"gmail_triage_abandoned", attempt:attempts, reason:error instanceof Error ? error.name : "unknown"});
        this.sql.exec("DELETE FROM gmail_suggestion_job WHERE id = ?", job.id);
        return;
      }
      console.warn({event:"gmail_triage_retry", attempt:attempts, reason:error instanceof Error ? error.name : "unknown"});
      const due = quota ? new Date(now).setUTCHours(24, 0, 0, 0) : now + Math.min(3_600_000, 30_000 * 2 ** Math.min(job.attempts, 7));
      this.sql.exec(
        "UPDATE gmail_suggestion_job SET attempts = ?, due = ?, quota = ? WHERE id = ?",
        attempts, due, Number(quota),
        job.id,
      );
      return;
    }
    this.sql.exec("DELETE FROM gmail_suggestion_job WHERE id = ?", job.id);
  }
}
