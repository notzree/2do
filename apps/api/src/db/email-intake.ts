import type { Task } from "../interfaces/plan.ts";
import type { TaskEmailProvenance } from "../interfaces/task-plugins.ts";
import type { CalendarLinkStatus } from "../interfaces/connectors.ts";
import { extractSenderEmail, normalizeSenderPattern, type SuggestedMute } from "../interfaces/agent-memory.ts";

export interface CandidateTaskRecord {
  id: string;
  revision: number;
  title: string;
  kind: Task["kind"];
  completed: boolean;
  schedule: Task["schedule"];
  due: Task["due"];
  meeting: Task["meeting"];
  parentId: string | null;
  deadlineEventId: string | null | undefined;
  calendarStatus: CalendarLinkStatus;
}

export interface CalendarDuplicateMatch {
  taskId: string;
  title: string;
  calendarStatus: CalendarLinkStatus;
  matchReason: "ical_uid" | "time_and_title";
}

export interface BusyConflict {
  id: string;
  title: string;
  start: string;
  end: string;
}

const stopWords = new Set([
  "the", "and", "for", "with", "that", "this", "from", "your", "have", "will", "about",
  "please", "hello", "thanks", "thank", "regards", "fwd", "re", "email", "message",
  "today", "tomorrow", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
]);

export function tokenizeQuery(text: string): string[] {
  const tokens = text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of tokens) {
    if (stopWords.has(token) || seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= 10) break;
  }
  return out;
}

function normalizedWordSet(text: string): Set<string> {
  return new Set(
    (text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter(
      (w) => !stopWords.has(w),
    ),
  );
}

export function titleOverlapScore(a: string, b: string): number {
  const cleanA = a.trim().toLowerCase();
  const cleanB = b.trim().toLowerCase();
  if (!cleanA || !cleanB) return 0;
  if (cleanA === cleanB || cleanA.includes(cleanB) || cleanB.includes(cleanA)) return 1;
  const setA = normalizedWordSet(a);
  const setB = normalizedWordSet(b);
  if (!setA.size || !setB.size) return 0;
  let shared = 0;
  for (const word of setA) if (setB.has(word)) shared++;
  const union = setA.size + setB.size - shared;
  return union ? shared / union : 0;
}

export function migrateEmailIntake(sql: SqlStorage) {
  const hasFts =
    sql
      .exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_search_fts'")
      .toArray().length > 0;
  sql.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS task_search_fts USING fts5(
      taskId UNINDEXED,
      title,
      location,
      rawInput,
      tokenize='unicode61'
    );
    CREATE TRIGGER IF NOT EXISTS task_search_fts_insert AFTER INSERT ON task BEGIN
      INSERT INTO task_search_fts(taskId, title, location, rawInput)
      VALUES (
        NEW.id,
        coalesce(json_extract(NEW.document, '$.title'), ''),
        coalesce(json_extract(NEW.document, '$.meeting.location'), ''),
        coalesce(json_extract(NEW.document, '$.rawInput'), '')
      );
    END;
    CREATE TRIGGER IF NOT EXISTS task_search_fts_update AFTER UPDATE ON task BEGIN
      DELETE FROM task_search_fts WHERE taskId = OLD.id;
      INSERT INTO task_search_fts(taskId, title, location, rawInput)
      VALUES (
        NEW.id,
        coalesce(json_extract(NEW.document, '$.title'), ''),
        coalesce(json_extract(NEW.document, '$.meeting.location'), ''),
        coalesce(json_extract(NEW.document, '$.rawInput'), '')
      );
    END;
    CREATE TRIGGER IF NOT EXISTS task_search_fts_delete AFTER DELETE ON task BEGIN
      DELETE FROM task_search_fts WHERE taskId = OLD.id;
    END;

    CREATE TABLE IF NOT EXISTS email_source_record (
      provider TEXT NOT NULL,
      id TEXT NOT NULL,
      thread TEXT NOT NULL,
      rfcMessageId TEXT,
      icalUid TEXT,
      sender TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      evidence TEXT NOT NULL DEFAULT '',
      sourceUrl TEXT NOT NULL DEFAULT '',
      receivedAt INTEGER NOT NULL,
      disposition TEXT NOT NULL DEFAULT 'pending',
      PRIMARY KEY (provider, id)
    );
    CREATE INDEX IF NOT EXISTS email_source_thread ON email_source_record(provider, thread, receivedAt DESC);
    CREATE INDEX IF NOT EXISTS email_source_ical ON email_source_record(icalUid) WHERE icalUid IS NOT NULL;

    CREATE TABLE IF NOT EXISTS email_task_provenance (
      taskId TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      messageId TEXT NOT NULL,
      role TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      PRIMARY KEY (taskId, provider, messageId)
    );
    CREATE INDEX IF NOT EXISTS email_provenance_source ON email_task_provenance(provider, messageId);

    CREATE TABLE IF NOT EXISTS email_inbox_source (
      itemId TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      messageId TEXT NOT NULL,
      role TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS calendar_event_uid (
      taskId TEXT PRIMARY KEY REFERENCES task(id) ON DELETE CASCADE,
      account TEXT NOT NULL,
      icalUid TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS calendar_uid_lookup ON calendar_event_uid(icalUid);

    CREATE TABLE IF NOT EXISTS email_sender_feedback (
      sender TEXT PRIMARY KEY,
      dismissals INTEGER NOT NULL DEFAULT 0,
      suggestionDismissedAt TEXT,
      lastDismissedAt TEXT NOT NULL
    );
  `);
  if (!hasFts) {
    sql.exec(`
      INSERT INTO task_search_fts(taskId, title, location, rawInput)
      SELECT
        id,
        coalesce(json_extract(document, '$.title'), ''),
        coalesce(json_extract(document, '$.meeting.location'), ''),
        coalesce(json_extract(document, '$.rawInput'), '')
      FROM task
    `);
  }
}

export class EmailIntakeLedger {
  constructor(private readonly sql: SqlStorage) {}

  recordSource(input: {
    provider: string;
    id: string;
    thread: string;
    rfcMessageId?: string;
    icalUid?: string;
    sender?: string;
    subject?: string;
    evidence?: string;
    sourceUrl: string;
    receivedAt: number;
    disposition?: string;
  }) {
    this.sql.exec(
      `INSERT INTO email_source_record(provider, id, thread, rfcMessageId, icalUid, sender, subject, evidence, sourceUrl, receivedAt, disposition)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(provider, id) DO UPDATE SET
         evidence = CASE WHEN excluded.evidence <> '' THEN excluded.evidence ELSE email_source_record.evidence END,
         subject = CASE WHEN excluded.subject <> '' THEN excluded.subject ELSE email_source_record.subject END,
         sender = CASE WHEN excluded.sender <> '' THEN excluded.sender ELSE email_source_record.sender END,
         icalUid = coalesce(excluded.icalUid, email_source_record.icalUid),
         rfcMessageId = coalesce(excluded.rfcMessageId, email_source_record.rfcMessageId),
         disposition = excluded.disposition`,
      input.provider,
      input.id,
      input.thread,
      input.rfcMessageId ?? null,
      input.icalUid ?? null,
      (input.sender ?? "").slice(0, 320),
      (input.subject ?? "").slice(0, 240),
      (input.evidence ?? "").slice(0, 500),
      input.sourceUrl,
      input.receivedAt,
      input.disposition ?? "proposed",
    );
  }

  linkInboxItem(itemId: string, provider: string, messageId: string, role: "created" | "amended") {
    this.sql.exec(
      `INSERT OR REPLACE INTO email_inbox_source(itemId, provider, messageId, role) VALUES(?,?,?,?)`,
      itemId,
      provider,
      messageId,
      role,
    );
  }

  recordAppliedInboxItem(itemId: string, taskIds: readonly string[], at = new Date().toISOString()) {
    const link = this.sql
      .exec<{ provider: string; messageId: string; role: string }>(
        "SELECT provider, messageId, role FROM email_inbox_source WHERE itemId=?",
        itemId,
      )
      .toArray()[0];
    if (!link) return;
    for (const taskId of new Set(taskIds)) {
      const exists = this.sql
        .exec("SELECT 1 FROM task WHERE id=?", taskId)
        .toArray().length > 0;
      if (!exists) continue;
      this.sql.exec(
        `INSERT INTO email_task_provenance(taskId, provider, messageId, role, createdAt)
         VALUES(?,?,?,?,?)
         ON CONFLICT(taskId, provider, messageId) DO UPDATE SET role=excluded.role`,
        taskId,
        link.provider,
        link.messageId,
        link.role,
        at,
      );
    }
    this.sql.exec(
      "UPDATE email_source_record SET disposition='applied' WHERE provider=? AND id=?",
      link.provider,
      link.messageId,
    );
  }

  provenanceForTask(taskId: string): TaskEmailProvenance[] {
    return this.sql
      .exec<{
        provider: string;
        subject: string;
        sender: string;
        evidence: string;
        sourceUrl: string;
        receivedAt: number;
        role: "created" | "amended";
      }>(
        `SELECT s.provider, s.subject, s.sender, s.evidence, s.sourceUrl, s.receivedAt, p.role
         FROM email_task_provenance p
         JOIN email_source_record s ON s.provider = p.provider AND s.id = p.messageId
         WHERE p.taskId = ?
         ORDER BY s.receivedAt DESC
         LIMIT 10`,
        taskId,
      )
      .toArray();
  }

  setCalendarIcalUid(taskId: string, account: string, icalUid: string) {
    this.sql.exec(
      `INSERT INTO calendar_event_uid(taskId, account, icalUid) VALUES(?,?,?)
       ON CONFLICT(taskId) DO UPDATE SET account=excluded.account, icalUid=excluded.icalUid`,
      taskId,
      account,
      icalUid,
    );
  }

  private calendarStatusFor(origin: string | null, conflict: number | null): CalendarLinkStatus {
    if (!origin) return "unlinked";
    if (origin === "google") return "imported";
    return conflict ? "conflict" : "linked";
  }

  private toCandidate(row: {
    document: string;
    origin: string | null;
    conflict: number | null;
  }): CandidateTaskRecord {
    const t = JSON.parse(row.document) as Task;
    return {
      id: t.id,
      revision: t.revision,
      title: t.title,
      kind: t.kind,
      completed: t.completed,
      schedule: t.schedule,
      due: t.due,
      meeting: t.meeting,
      parentId: t.parentId,
      deadlineEventId: t.deadlineEventId,
      calendarStatus: this.calendarStatusFor(row.origin, row.conflict),
    };
  }

  searchCandidateTasks(
    queryText: string,
    referenceMs: number,
    thread?: string,
    provider = "gmail",
    limit = 10,
  ): CandidateTaskRecord[] {
    const byId = new Map<string, CandidateTaskRecord>();
    const addRows = (
      rows: { document: string; origin: string | null; conflict: number | null }[],
    ) => {
      for (const row of rows) {
        const candidate = this.toCandidate(row);
        if (!byId.has(candidate.id)) byId.set(candidate.id, candidate);
      }
    };

    // 1. Tasks previously linked to this email thread (highest priority).
    if (thread) {
      addRows(
        this.sql
          .exec<{ document: string; origin: string | null; conflict: number | null }>(
            `SELECT t.document, c.origin, c.conflict
             FROM email_task_provenance p
             JOIN email_source_record s ON s.provider = p.provider AND s.id = p.messageId
             JOIN task t ON t.id = p.taskId
             LEFT JOIN calendar_link c ON c.taskId = t.id
             WHERE s.provider = ? AND s.thread = ?
             ORDER BY s.receivedAt DESC
             LIMIT 6`,
            provider,
            thread,
          )
          .toArray(),
      );
    }

    // 2. Fast FTS5 lexical matches against open tasks and events.
    const tokens = tokenizeQuery(queryText);
    if (tokens.length) {
      const matchQuery = tokens.map((w) => '"' + w.replaceAll('"', "") + '"*').join(" OR ");
      addRows(
        this.sql
          .exec<{ document: string; origin: string | null; conflict: number | null }>(
            `SELECT t.document, c.origin, c.conflict
             FROM task_search_fts f
             JOIN task t ON t.id = f.taskId
             LEFT JOIN calendar_link c ON c.taskId = t.id
             WHERE task_search_fts MATCH ? AND json_extract(t.document, '$.status') = 'planned'
             ORDER BY bm25(task_search_fts)
             LIMIT ?`,
            matchQuery,
            limit,
          )
          .toArray(),
      );
    }

    // 3. Upcoming scheduled/due window (-1d to +21d) for temporal context and mutations.
    if (byId.size < limit) {
      const from = new Date(referenceMs - 86_400_000).toISOString().slice(0, 10);
      const to = new Date(referenceMs + 21 * 86_400_000).toISOString();
      addRows(
        this.sql
          .exec<{ document: string; origin: string | null; conflict: number | null }>(
            `SELECT t.document, c.origin, c.conflict
             FROM task t
             LEFT JOIN calendar_link c ON c.taskId = t.id
             WHERE json_extract(t.document, '$.status') = 'planned'
               AND coalesce(
                 json_extract(t.document, '$.schedule.start'),
                 json_extract(t.document, '$.schedule.date'),
                 json_extract(t.document, '$.due.date'),
                 json_extract(t.document, '$.due.at')
               ) BETWEEN ? AND ?
             ORDER BY coalesce(
               json_extract(t.document, '$.schedule.start'),
               json_extract(t.document, '$.schedule.date'),
               json_extract(t.document, '$.due.date'),
               json_extract(t.document, '$.due.at')
             )
             LIMIT ?`,
            from,
            to,
            limit,
          )
          .toArray(),
      );
    }

    return [...byId.values()].slice(0, limit);
  }

  findDuplicateCalendarEvent(input: {
    icalUid?: string;
    title?: string;
    schedule?: Task["schedule"];
  }): CalendarDuplicateMatch | null {
    if (input.icalUid) {
      const match = this.sql
        .exec<{
          id: string;
          document: string;
          origin: string | null;
          conflict: number | null;
        }>(
          `SELECT t.id, t.document, c.origin, c.conflict
           FROM calendar_event_uid u
           JOIN task t ON t.id = u.taskId
           LEFT JOIN calendar_link c ON c.taskId = t.id
           WHERE u.icalUid = ?
           LIMIT 1`,
          input.icalUid,
        )
        .toArray()[0];
      if (match) {
        const t = JSON.parse(match.document) as Task;
        if (t.schedule) {
          return {
            taskId: match.id,
            title: t.title,
            calendarStatus: this.calendarStatusFor(match.origin, match.conflict),
            matchReason: "ical_uid",
          };
        }
      }
    }

    if (input.schedule?.type === "fixed" && input.title) {
      const targetStart = Date.parse(input.schedule.start);
      const targetEnd = Date.parse(input.schedule.end);
      if (!Number.isFinite(targetStart) || !Number.isFinite(targetEnd)) return null;
      const windowStart = new Date(targetStart - 15 * 60_000).toISOString();
      const windowEnd = new Date(targetStart + 15 * 60_000).toISOString();
      const rows = this.sql
        .exec<{
          id: string;
          document: string;
          origin: string | null;
          conflict: number | null;
        }>(
          `SELECT t.id, t.document, c.origin, c.conflict
           FROM task t
           JOIN calendar_link c ON c.taskId = t.id
           WHERE json_extract(t.document, '$.kind') = 'event'
             AND json_extract(t.document, '$.schedule.type') = 'fixed'
             AND julianday(json_extract(t.document, '$.schedule.start')) BETWEEN julianday(?) AND julianday(?)
           LIMIT 16`,
          windowStart,
          windowEnd,
        )
        .toArray();
      for (const row of rows) {
        const existing = JSON.parse(row.document) as Task;
        if (existing.schedule?.type !== "fixed") continue;
        const startDiff = Math.abs(Date.parse(existing.schedule.start) - targetStart);
        const endDiff = Math.abs(Date.parse(existing.schedule.end) - targetEnd);
        if (
          startDiff <= 5 * 60_000 &&
          endDiff <= 15 * 60_000 &&
          titleOverlapScore(existing.title, input.title) >= 0.4
        ) {
          return {
            taskId: row.id,
            title: existing.title,
            calendarStatus: this.calendarStatusFor(row.origin, row.conflict),
            matchReason: "time_and_title",
          };
        }
      }
    }
    return null;
  }

  findConflictingEvents(
    schedule: { type: "fixed"; start: string; end: string },
    excludeTaskId?: string,
  ): BusyConflict[] {
    const rows = this.sql
      .exec<{ document: string }>(
        `SELECT document FROM task
         WHERE json_extract(document, '$.status') = 'planned'
           AND json_extract(document, '$.kind') = 'event'
           AND json_extract(document, '$.schedule.type') = 'fixed'
           AND coalesce(json_extract(document, '$.meeting.busy'), 1) != 0
           AND julianday(json_extract(document, '$.schedule.start')) < julianday(?)
           AND julianday(json_extract(document, '$.schedule.end')) > julianday(?)
         LIMIT 8`,
        schedule.end,
        schedule.start,
      )
      .toArray();
    return rows.flatMap(({ document }) => {
      const t = JSON.parse(document) as Task;
      if (t.id === excludeTaskId || t.schedule?.type !== "fixed") return [];
      return [{ id: t.id, title: t.title, start: t.schedule.start, end: t.schedule.end }];
    });
  }

  dependentLocalTasks(eventId: string): CandidateTaskRecord[] {
    const rows = this.sql
      .exec<{ document: string; origin: string | null; conflict: number | null }>(
        `SELECT t.document, c.origin, c.conflict
         FROM task t
         LEFT JOIN calendar_link c ON c.taskId = t.id
         WHERE json_extract(t.document, '$.status') = 'planned'
           AND (
             json_extract(t.document, '$.deadlineEventId') = ?
             OR t.id IN (SELECT prerequisite FROM dependency WHERE dependent = ?)
             OR t.id IN (SELECT dependent FROM dependency WHERE prerequisite = ?)
           )
           AND coalesce(c.origin, 'local') <> 'google'
         LIMIT 8`,
        eventId,
        eventId,
        eventId,
      )
      .toArray();
    return rows.map((row) => this.toCandidate(row));
  }

  recordSenderDismissal(rawSender: string | undefined, atIso = new Date().toISOString()) {
    const sender = extractSenderEmail(rawSender) ?? (rawSender ? normalizeSenderPattern(rawSender) : null);
    if (!sender) return;
    this.sql.exec(
      `INSERT INTO email_sender_feedback(sender, dismissals, suggestionDismissedAt, lastDismissedAt)
       VALUES(?, 1, NULL, ?)
       ON CONFLICT(sender) DO UPDATE SET
         dismissals = email_sender_feedback.dismissals + 1,
         lastDismissedAt = excluded.lastDismissedAt`,
      sender,
      atIso,
    );
  }

  recordRejectedInboxItem(itemId: string, fallbackSender?: string) {
    const link = this.sql
      .exec<{ provider: string; messageId: string }>(
        "SELECT provider, messageId FROM email_inbox_source WHERE itemId=?",
        itemId,
      )
      .toArray()[0];
    let sender = fallbackSender;
    if (link) {
      this.sql.exec(
        "UPDATE email_source_record SET disposition='dismissed' WHERE provider=? AND id=?",
        link.provider,
        link.messageId,
      );
      if (!sender) {
        sender = this.sql
          .exec<{ sender: string }>(
            "SELECT sender FROM email_source_record WHERE provider=? AND id=?",
            link.provider,
            link.messageId,
          )
          .toArray()[0]?.sender;
      }
    }
    this.recordSenderDismissal(sender);
  }

  suggestedMutes(minDismissals = 3): SuggestedMute[] {
    return this.sql
      .exec<{ sender: string; dismissals: number }>(
        `SELECT sender, dismissals FROM email_sender_feedback
         WHERE dismissals >= ? AND suggestionDismissedAt IS NULL
         ORDER BY dismissals DESC, lastDismissedAt DESC
         LIMIT 10`,
        minDismissals,
      )
      .toArray();
  }

  dismissMuteSuggestion(rawSender: string, atIso = new Date().toISOString()) {
    const sender = extractSenderEmail(rawSender) ?? normalizeSenderPattern(rawSender);
    if (!sender) return;
    this.sql.exec(
      `INSERT INTO email_sender_feedback(sender, dismissals, suggestionDismissedAt, lastDismissedAt)
       VALUES(?, 0, ?, ?)
       ON CONFLICT(sender) DO UPDATE SET suggestionDismissedAt = excluded.suggestionDismissedAt`,
      sender,
      atIso,
      atIso,
    );
  }
}
