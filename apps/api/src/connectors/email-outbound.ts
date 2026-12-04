import { gmail } from "@googleapis/gmail";
import type { OAuth2Client } from "google-auth-library";
import { extractSenderEmail } from "../interfaces/agent-memory.ts";
import { defaultMailCapabilities, type MailCapabilities } from "../interfaces/connectors.ts";
import { gmailComposeScope, invalidGoogleGrant } from "./auth.ts";
import { httpStatus } from "./google.ts";

const network = { timeout: 15_000, retry: false };

export function sanitizeMimeHeader(value: string): string {
  return value.replace(/[\r\n\0]+/g, " ").trim();
}

export function encodeMimeHeader(value: string): string {
  const clean = sanitizeMimeHeader(value);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

export function makeRfcMessageId(opId: string): string {
  const safe = opId.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 64) || crypto.randomUUID();
  return `<2do-${safe}@2do.local>`;
}

export function buildRfc2822Raw(input: {
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  rfcMessageId: string;
  opId: string;
  inReplyTo?: string;
  references?: string[];
}): string {
  const cleanTo = input.to.map(sanitizeMimeHeader).filter(Boolean);
  const cleanCc = (input.cc ?? []).map(sanitizeMimeHeader).filter(Boolean);
  const headers: string[] = [
    `From: ${sanitizeMimeHeader(input.from)}`,
    `To: ${cleanTo.join(", ")}`,
    ...(cleanCc.length ? [`Cc: ${cleanCc.join(", ")}`] : []),
    `Subject: ${encodeMimeHeader(input.subject)}`,
    `Message-ID: ${sanitizeMimeHeader(input.rfcMessageId)}`,
    ...(input.inReplyTo ? [`In-Reply-To: ${sanitizeMimeHeader(input.inReplyTo)}`] : []),
    ...(input.references?.length
      ? [`References: ${input.references.map(sanitizeMimeHeader).filter(Boolean).join(" ")}`]
      : input.inReplyTo
        ? [`References: ${sanitizeMimeHeader(input.inReplyTo)}`]
        : []),
    `X-2do-Op-Id: ${sanitizeMimeHeader(input.opId)}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
  ];
  const normalizedBody = input.body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, "\r\n");
  const mime = headers.join("\r\n") + "\r\n\r\n" + normalizedBody;
  return Buffer.from(mime, "utf8").toString("base64url");
}

export function computeNewRecipients(
  to: readonly string[],
  cc: readonly string[],
  knownParticipants: readonly string[],
): string[] {
  const known = new Set(
    knownParticipants
      .map((p) => extractSenderEmail(p) ?? p.trim().toLowerCase())
      .filter(Boolean),
  );
  const added: string[] = [];
  for (const raw of [...to, ...cc]) {
    const email = extractSenderEmail(raw) ?? raw.trim().toLowerCase();
    if (email && !known.has(email) && !added.includes(email)) added.push(email);
  }
  return added;
}

export interface EmailThreadContext {
  threadId: string;
  messageCount: number;
  participants: string[];
  latestRfcMessageId?: string;
  references: string[];
  subject?: string;
}

export interface GmailComposeTransport {
  threadContext(threadId: string): Promise<EmailThreadContext | null>;
  threadMessageCount(threadId: string): Promise<number>;
  findSentByRfcMessageId(rfcMessageId: string): Promise<string | null>;
  createDraft(input: {
    raw: string;
    threadId?: string;
  }): Promise<{ draftId: string; messageId?: string; threadId?: string; draftUrl: string }>;
  sendMessage(input: {
    raw: string;
    threadId?: string;
  }): Promise<{ sentMessageId: string; threadId?: string }>;
}

export function gmailComposeTransport(
  auth: OAuth2Client,
  accountEmail: string,
): GmailComposeTransport {
  const users = gmail({ version: "v1", auth, ...network }).users;
  const userId = "me";

  function header(
    headers: Array<{ name?: string | null; value?: string | null }> | undefined,
    name: string,
  ): string | undefined {
    return headers?.find((h) => h.name?.toLowerCase() === name)?.value?.trim() || undefined;
  }

  return {
    async threadContext(threadId) {
      try {
        const { data } = await users.threads.get({
          userId,
          id: threadId,
          format: "metadata",
          metadataHeaders: ["From", "To", "Cc", "Reply-To", "Subject", "Message-ID", "References"],
        });
        const messages = (data.messages ?? []).filter((m) => !m.labelIds?.includes("DRAFT"));
        const participants = new Set<string>();
        const references: string[] = [];
        let latestRfcMessageId: string | undefined;
        let subject: string | undefined;
        for (const msg of messages) {
          const hs = msg.payload?.headers;
          for (const key of ["from", "to", "cc", "reply-to"]) {
            const raw = header(hs, key);
            if (!raw) continue;
            for (const part of raw.split(",")) {
              const email = extractSenderEmail(part);
              if (email) participants.add(email);
            }
          }
          const msgId = header(hs, "message-id");
          if (msgId) {
            latestRfcMessageId = msgId;
            if (!references.includes(msgId)) references.push(msgId);
          }
          const refs = header(hs, "references");
          if (refs) {
            for (const ref of refs.split(/\s+/)) {
              const clean = ref.trim();
              if (clean && !references.includes(clean)) references.push(clean);
            }
          }
          const subj = header(hs, "subject");
          if (subj) subject = subj;
        }
        return {
          threadId,
          messageCount: messages.length,
          participants: [...participants],
          latestRfcMessageId,
          references: references.slice(-12),
          subject,
        };
      } catch (error) {
        if (httpStatus(error) === 404) return null;
        throw error;
      }
    },

    async threadMessageCount(threadId) {
      const { data } = await users.threads.get({
        userId,
        id: threadId,
        format: "minimal",
        fields: "messages(id,labelIds)",
      });
      return (data.messages ?? []).filter((m) => !m.labelIds?.includes("DRAFT")).length;
    },

    async findSentByRfcMessageId(rfcMessageId) {
      const stripped = rfcMessageId.replace(/^<|>$/g, "").trim();
      if (!stripped) return null;
      const { data } = await users.messages.list({
        userId,
        q: `in:sent rfc822msgid:${stripped}`,
        maxResults: 1,
      });
      return data.messages?.[0]?.id ?? null;
    },

    async createDraft({ raw, threadId }) {
      const { data } = await users.drafts.create({
        userId,
        requestBody: {
          message: {
            raw,
            ...(threadId ? { threadId } : {}),
          },
        },
      });
      const draftId = data.id ?? "";
      const messageId = data.message?.id ?? undefined;
      const resolvedThread = data.message?.threadId ?? threadId;
      const draftUrl = `https://mail.google.com/mail/?authuser=${encodeURIComponent(accountEmail)}#drafts?compose=${encodeURIComponent(messageId || draftId)}`;
      return { draftId, messageId, threadId: resolvedThread, draftUrl };
    },

    async sendMessage({ raw, threadId }) {
      const { data } = await users.messages.send({
        userId,
        requestBody: {
          raw,
          ...(threadId ? { threadId } : {}),
        },
      });
      if (!data.id) throw new Error("Gmail send response missing message ID.");
      return { sentMessageId: data.id, threadId: data.threadId ?? threadId };
    },
  };
}

export type OutboundEmailSettlement =
  | { status: "drafted"; draftId: string; draftUrl: string }
  | { status: "sent"; sentMessageId: string }
  | { status: "stale_thread"; reason: string }
  | { status: "failed"; reason: string };

export interface OutboundEmailOpInput {
  opId: string;
  kind: "draft" | "send";
  account: string;
  generation: string;
  inboxItemId: string;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string[];
  expectedThreadCount?: number;
  forceStaleThread?: boolean;
}

type StoredOutboundRow = {
  opId: string;
  kind: "draft" | "send";
  account: string;
  generation: string;
  inboxItemId: string;
  threadId: string | null;
  inReplyTo: string | null;
  referencesJson: string | null;
  expectedThreadCount: number | null;
  forceStaleThread: number;
  rfcMessageId: string;
  toJson: string;
  ccJson: string;
  subject: string;
  body: string;
  draftId: string | null;
  sentMessageId: string | null;
  status: "queued" | "sending" | "drafted" | "sent" | "stale_thread" | "failed";
  attempts: number;
  due: number | null;
  error: string | null;
}

export class EmailOutboundOutbox {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS gmail_outbound_op (
      opId TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      account TEXT NOT NULL,
      generation TEXT NOT NULL,
      inboxItemId TEXT NOT NULL,
      threadId TEXT,
      inReplyTo TEXT,
      referencesJson TEXT,
      expectedThreadCount INTEGER,
      forceStaleThread INTEGER NOT NULL DEFAULT 0,
      rfcMessageId TEXT NOT NULL,
      toJson TEXT NOT NULL,
      ccJson TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      draftId TEXT,
      sentMessageId TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      attempts INTEGER NOT NULL DEFAULT 0,
      due INTEGER,
      error TEXT
    )`);
    sql.exec("CREATE INDEX IF NOT EXISTS gmail_outbound_due ON gmail_outbound_op(due, opId)");
  }

  enqueue(input: OutboundEmailOpInput, now = Date.now()) {
    const existing = this.sql
      .exec<{ status: string }>("SELECT status FROM gmail_outbound_op WHERE opId=?", input.opId)
      .toArray()[0];
    if (existing) {
      // Allow re-queueing ONLY after stale_thread when user explicitly forces send or downgrades to draft.
      if (existing.status === "stale_thread" && (input.forceStaleThread || input.kind === "draft")) {
        this.sql.exec(
          `UPDATE gmail_outbound_op
           SET kind=?, subject=?, body=?, forceStaleThread=?, status='queued', due=?, error=NULL
           WHERE opId=? AND status='stale_thread'`,
          input.kind,
          input.subject,
          input.body,
          input.forceStaleThread ? 1 : 0,
          now,
          input.opId,
        );
      }
      return;
    }
    this.sql.exec(
      `INSERT INTO gmail_outbound_op(
        opId, kind, account, generation, inboxItemId, threadId, inReplyTo, referencesJson,
        expectedThreadCount, forceStaleThread, rfcMessageId, toJson, ccJson, subject, body, status, attempts, due
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',0,?)`,
      input.opId,
      input.kind,
      input.account,
      input.generation,
      input.inboxItemId,
      input.threadId ?? null,
      input.inReplyTo ?? null,
      input.references?.length ? JSON.stringify(input.references) : null,
      input.expectedThreadCount ?? null,
      input.forceStaleThread ? 1 : 0,
      makeRfcMessageId(input.opId),
      JSON.stringify(input.to),
      JSON.stringify(input.cc),
      input.subject,
      input.body,
      now,
    );
  }

  nextDue(): number | null {
    return (
      this.sql
        .exec<{ due: number | null }>(
          "SELECT min(due) due FROM gmail_outbound_op WHERE status IN ('queued','sending') AND due IS NOT NULL",
        )
        .one().due ?? null
    );
  }

  clear() {
    this.sql.exec("DELETE FROM gmail_outbound_op");
  }

  get(opId: string): StoredOutboundRow | undefined {
    return this.sql
      .exec<StoredOutboundRow>("SELECT * FROM gmail_outbound_op WHERE opId=?", opId)
      .toArray()[0];
  }

  async processOne(
    now: number,
    ctx: {
      grant: {
        email: string;
        generation?: string;
        installed: number;
        permissions: string[];
        reconnectRequired?: boolean;
        mailCapabilities?: MailCapabilities;
      } | null;
      closing: boolean;
      transport: GmailComposeTransport;
      settle: (inboxItemId: string, outcome: OutboundEmailSettlement) => Promise<void>;
    },
  ): Promise<boolean> {
    const [op] = this.sql
      .exec<StoredOutboundRow>(
        "SELECT * FROM gmail_outbound_op WHERE status IN ('queued','sending') AND due IS NOT NULL AND due <= ? ORDER BY due, opId LIMIT 1",
        now,
      )
      .toArray();
    if (!op) return false;

    const fail = async (reason: string) => {
      this.sql.exec(
        "UPDATE gmail_outbound_op SET status='failed', due=NULL, error=? WHERE opId=?",
        reason,
        op.opId,
      );
      await ctx.settle(op.inboxItemId, { status: "failed", reason });
    };

    const g = ctx.grant;
    const currentGen = g ? (g.generation ?? String(g.installed)) : null;
    const caps = g?.mailCapabilities ?? defaultMailCapabilities;
    if (
      !g ||
      ctx.closing ||
      g.reconnectRequired ||
      currentGen !== op.generation ||
      g.email !== op.account
    ) {
      await fail("The Gmail connection changed before this email could be delivered.");
      return true;
    }
    if (!g.permissions.includes(gmailComposeScope)) {
      await fail("Gmail compose permission is not granted. Enable drafting in Settings → Agents.");
      return true;
    }
    if (op.kind === "draft" && !caps.draft) {
      await fail("Gmail drafting is disabled in Settings → Agents.");
      return true;
    }
    if (op.kind === "send" && !caps.send) {
      await fail("Sending email replies from 2do is disabled in Settings → Agents.");
      return true;
    }

    try {
      // Guard 2: Reconcile Sent folder before retrying any previously attempted send (at-most-once guarantee!).
      if (op.kind === "send" && op.attempts > 0) {
        const alreadySentId = await ctx.transport.findSentByRfcMessageId(op.rfcMessageId);
        if (alreadySentId) {
          this.sql.exec(
            "UPDATE gmail_outbound_op SET status='sent', sentMessageId=?, due=NULL, error=NULL WHERE opId=?",
            alreadySentId,
            op.opId,
          );
          await ctx.settle(op.inboxItemId, { status: "sent", sentMessageId: alreadySentId });
          return true;
        }
      }

      // Guard 3: Stale-thread check before sending a threaded reply.
      if (
        op.kind === "send" &&
        op.threadId &&
        op.expectedThreadCount !== null &&
        op.forceStaleThread === 0
      ) {
        const liveCount = await ctx.transport.threadMessageCount(op.threadId);
        if (liveCount > op.expectedThreadCount) {
          const reason =
            "A newer reply arrived in this thread after this message was prepared. Review the thread before sending.";
          this.sql.exec(
            "UPDATE gmail_outbound_op SET status='stale_thread', due=NULL, error=? WHERE opId=?",
            reason,
            op.opId,
          );
          await ctx.settle(op.inboxItemId, { status: "stale_thread", reason });
          return true;
        }
      }

      const to = JSON.parse(op.toJson) as string[];
      const cc = JSON.parse(op.ccJson) as string[];
      const references = op.referencesJson ? (JSON.parse(op.referencesJson) as string[]) : undefined;
      const raw = buildRfc2822Raw({
        from: op.account,
        to,
        cc,
        subject: op.subject,
        body: op.body,
        rfcMessageId: op.rfcMessageId,
        opId: op.opId,
        inReplyTo: op.inReplyTo ?? undefined,
        references,
      });

      // Durable checkpoint BEFORE external HTTP call so a crash/timeout triggers reconciliation on retry.
      const nextAttempts = op.attempts + 1;
      const lease = now + 60_000;
      this.sql.exec(
        "UPDATE gmail_outbound_op SET status='sending', attempts=?, due=? WHERE opId=?",
        nextAttempts,
        lease,
        op.opId,
      );

      if (op.kind === "draft") {
        const draft = await ctx.transport.createDraft({
          raw,
          threadId: op.threadId ?? undefined,
        });
        this.sql.exec(
          "UPDATE gmail_outbound_op SET status='drafted', draftId=?, due=NULL, error=NULL WHERE opId=?",
          draft.draftId,
          op.opId,
        );
        await ctx.settle(op.inboxItemId, {
          status: "drafted",
          draftId: draft.draftId,
          draftUrl: draft.draftUrl,
        });
      } else {
        const sent = await ctx.transport.sendMessage({
          raw,
          threadId: op.threadId ?? undefined,
        });
        this.sql.exec(
          "UPDATE gmail_outbound_op SET status='sent', sentMessageId=?, due=NULL, error=NULL WHERE opId=?",
          sent.sentMessageId,
          op.opId,
        );
        await ctx.settle(op.inboxItemId, {
          status: "sent",
          sentMessageId: sent.sentMessageId,
        });
      }
      return true;
    } catch (error) {
      if (invalidGoogleGrant(error)) throw error;
      const status = httpStatus(error);
      const nextAttempts = op.attempts + 1;
      const permanent = status === 400 || status === 403 || status === 404 || nextAttempts >= 5;
      const message =
        error instanceof Error ? error.message.slice(0, 300) : "Gmail delivery failed.";
      if (permanent) {
        await fail(message);
      } else {
        const backoff = Math.min(30 * 60_000, 10_000 * 2 ** Math.min(nextAttempts, 8));
        this.sql.exec(
          "UPDATE gmail_outbound_op SET status='queued', due=?, error=? WHERE opId=?",
          now + backoff,
          message,
          op.opId,
        );
      }
      return true;
    }
  }
}
