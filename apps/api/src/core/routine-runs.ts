import type { AgentEventKind, RoutineEvent } from "../interfaces/agent-events.ts";
import { WorkersAiError } from "../workers-ai.ts";
import type { CommitTaskWrite } from "../interfaces/database.ts";
import type { ReminderInput } from "../interfaces/reminders.ts";

// Preserve existing registrations, occurrence IDs, and in-flight receipts. The
// SQLite tables predate provider-neutral event types and retain their old names.
type AdmitRoutine = (
  owner: string,
  id: string,
  instruction: string,
  day: string,
  zone: string,
  event: RoutineEvent,
  admissionKey: string,
) => Promise<void>;
type RunInput = {
  id: string;
  ruleId?: string;
  owner?: string;
  event?: RoutineEvent;
  handling?: string;
  anchor: number;
  due: number;
  expires?: number;
  day: string;
  zone: string;
};

export class RoutineRuns {
  constructor(private readonly sql: SqlStorage) {}

  // Clock occurrences and source events share admission, idempotency, and retries.
  enqueue(run: RunInput) {
    this.sql.exec(
      `INSERT INTO reminder_routine_run(id,ruleId,anchor,expires,due,day,zone,handling,input,owner)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
      run.id,
      run.ruleId ?? null,
      run.anchor,
      run.expires ?? Number.MAX_SAFE_INTEGER,
      run.due,
      run.day,
      run.zone,
      run.handling ?? null,
      run.event ? JSON.stringify(run.event) : null,
      run.owner ?? null,
    );
  }

  retryStatus(source: string) {
    const row = this.sql
      .exec<{ pending: number; at: number | null; quota: number }>(
        "SELECT count(*) pending,min(due) at,max(failure='quota') quota FROM reminder_routine_run WHERE json_extract(input,'$.source')=? AND due IS NOT NULL AND failure IS NOT NULL",
        source,
      )
      .one();
    return row.at === null ? undefined : { pending: row.pending, at: row.at, quota: !!row.quota };
  }

  subscribe(ruleId: string, kind: AgentEventKind, since: number) {
    this.sql.exec(
      "INSERT INTO gmail_routine_rule(ruleId,activeSince,eventKind) VALUES(?,?,?)",
      ruleId,
      since,
      kind,
    );
  }

  subscriptions(kind: AgentEventKind, occurredAt: number) {
    return this.sql
      .exec<{ id: string; generation: string; document: string }>(
        `SELECT r.id,r.generation,r.document FROM gmail_routine_rule e JOIN reminder_rule r ON r.id=e.ruleId
       WHERE e.eventKind=? AND e.activeSince<=? ORDER BY r.id`,
        kind,
        occurredAt,
      )
      .toArray()
      .map(({ id, generation, document }) => ({
        id,
        generation,
        rule: JSON.parse(document) as ReminderInput,
      }));
  }

  // Caller checks the subscription generation and source permissions in the same transaction.
  enqueueSubscription(
    runId: string,
    ruleId: string,
    data: unknown,
    due: number,
    expires: number,
    day: string,
    zone: string,
  ) {
    const created = this.sql
      .exec<{ sequence: number }>(
        "INSERT INTO gmail_routine_event(runId,ruleId,evidence) VALUES(?,?,?) ON CONFLICT(runId) DO NOTHING RETURNING sequence",
        runId,
        ruleId,
        JSON.stringify(data),
      )
      .toArray()[0];
    if (created)
      this.enqueue({ id: runId, ruleId, anchor: created.sequence, expires, due, day, zone });
  }

  admitted(id: string, now: number): RoutineEvent | undefined {
    const row = this.sql
      .exec<{ kind: AgentEventKind; data: string }>(
        "SELECT eventKind AS kind,evidence AS data FROM routine_run_context WHERE id=? AND attempts>0 AND expires>?",
        id,
        now,
      )
      .toArray()[0];
    if (row?.data) return row;
  }

  markPublished(id: string) {
    this.sql.exec("UPDATE gmail_routine_event SET published=1 WHERE runId=?", id);
  }

  settle(id: string, key: string, now = Date.now()) {
    const event = this.sql
      .exec<{ round: number; published: number }>(
        "SELECT round,published FROM gmail_routine_event WHERE runId=?",
        id,
      )
      .toArray()[0];
    if (!event || event.published || key !== (event.round ? id + "/" + event.round : id)) return;
    this.sql.exec("UPDATE gmail_routine_event SET round=round+1 WHERE runId=?", id);
    const due = now + Math.min(60, 2 ** Math.min(event.round, 6)) * 60_000;
    this.sql.exec("UPDATE reminder_routine_run SET due=min(expires,?) WHERE id=?", due, id);
  }

  revokeSource(source: string) {
    this.sql.exec(
      "DELETE FROM reminder_routine_run WHERE json_extract(input,'$.source')=?",
      source,
    );
  }

  revokeSubscriptions(kind: AgentEventKind) {
    this.sql.exec(
      "DELETE FROM reminder_routine_run WHERE ruleId IN (SELECT ruleId FROM gmail_routine_rule WHERE eventKind=?)",
      kind,
    );
    this.sql.exec(
      "DELETE FROM gmail_routine_event WHERE ruleId IN (SELECT ruleId FROM gmail_routine_rule WHERE eventKind=?)",
      kind,
    );
  }
  prune(now = Date.now(), limit = 100) {
    const cutoff = now - 30 * 86_400_000;
    this.sql.exec(
      `DELETE FROM reminder_routine_run WHERE id IN (
        SELECT id FROM reminder_routine_run
        WHERE due IS NULL AND (expires < ? OR (expires >= 9000000000000000 AND anchor > 1000000000000 AND anchor < ?))
        LIMIT ?
      )`,
      cutoff,
      cutoff,
      limit,
    );
    this.sql.exec(
      `DELETE FROM gmail_routine_event WHERE runId IN (
        SELECT e.runId FROM gmail_routine_event e
        LEFT JOIN reminder_routine_run r ON r.id = e.runId
        WHERE r.id IS NULL
        LIMIT ?
      )`,
      limit,
    );
  }
  async deliverDue(
    commit: CommitTaskWrite,
    now: number,
    paused: () => boolean,
    admit: AdmitRoutine,
  ) {
    const jobs = await commit(() => {
      if (paused()) return [];
      this.sql.exec(
        "DELETE FROM reminder_routine_run WHERE rowid IN (SELECT rowid FROM reminder_routine_run WHERE due IS NOT NULL AND expires<=? LIMIT ?)",
        now,
        32,
      );
      const rows = this.sql
        .exec<{
          id: string;
          owner: string;
          document: string | null;
          input: string | null;
          attempts: number;
          day: string;
          zone: string;
          expires: number;
          round: number;
          eventKind: AgentEventKind;
          evidence: string | null;
        }>(
          `SELECT u.id,coalesce(u.owner,o.owner) AS owner,r.document,u.input,u.attempts,u.day,u.zone,u.expires,u.round,u.eventKind,u.evidence
         FROM routine_run_context u LEFT JOIN reminder_routine_owner o USING(ruleId) LEFT JOIN reminder_rule r ON r.id=u.ruleId
         WHERE u.due<=? AND u.expires>? ORDER BY u.due LIMIT 4`,
          now,
          now,
        )
        .toArray();
      for (const job of rows)
        this.sql.exec(
          "UPDATE reminder_routine_run SET due=?, attempts=attempts+1 WHERE id=?",
          Math.min(job.expires, now + 60_000),
          job.id,
        );
      return rows;
    });
    await Promise.all(
      jobs.map(async (job) => {
        const trigger = job.document
          ? (JSON.parse(job.document) as ReminderInput).trigger
          : undefined;
        const event: RoutineEvent = job.input
          ? JSON.parse(job.input)
          : { kind: job.eventKind, ...(job.evidence && { data: job.evidence }) };
        const instruction = trigger && "instruction" in trigger ? trigger.instruction : "";
        try {
          await admit(
            job.owner,
            job.id,
            instruction,
            job.day,
            job.zone,
            event,
            job.round ? job.id + "/" + job.round : job.id,
          );
          await commit(() => {
            this.sql.exec(
              "UPDATE reminder_routine_run SET due=NULL,decision=NULL,failure=NULL,handling=CASE WHEN input IS NULL THEN handling END,input=json_remove(input,'$.data') WHERE id=? AND NOT EXISTS (SELECT 1 FROM routine_run_context WHERE id=? AND round<>?)",
              job.id,
              job.id,
              job.round,
            );
          });
        } catch (error) {
          const attempts = job.attempts + 1;
          const quota = error instanceof WorkersAiError && error.dailyQuotaExceeded;
          const exhausted = !quota && attempts >= 8;
          const retry = quota
            ? new Date(now).setUTCHours(24, 0, 0, 0)
            : now + 60_000 * 2 ** Math.min(job.attempts, 6);
          await commit(() => {
            this.sql.exec(
              "UPDATE reminder_routine_run SET due=?,failure=? WHERE id=? AND attempts=?",
              exhausted ? null : Math.min(job.expires, retry),
              exhausted ? "failed" : quota ? "quota" : "retry",
              job.id,
              attempts,
            );
          });
        }
      }),
    );
  }
}
