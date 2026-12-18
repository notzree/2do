import { Temporal } from "@js-temporal/polyfill";
import type { EmailRoutines } from "./email-routines.ts";
import type { AgentsWorkspace } from "./agents-workspace.ts";
import type { AgentInbox } from "./agent-inbox.ts";
import { afterQuiet, nextDaily, type PlannerReminders } from "./reminders.ts";
import type { MailAction, MailDecision } from "../agents/email-triage.ts";
import type { Task } from "../interfaces/plan.ts";
import {
  defaultMailCapabilities,
  type CalendarLinkStatus,
  type MailCapabilities,
} from "../interfaces/connectors.ts";
import type { InboxEmailPreview } from "../interfaces/agent-inbox.ts";
import { computeNewRecipients } from "../connectors/email-outbound.ts";
import type { InboxCommand } from "../db/schema.ts";
import type { EmailIntakeLedger } from "../db/email-intake.ts";
import { digestUuid, stableInboxKey } from "./agent-keys.ts";
import type { CommitTaskWrite } from "../interfaces/database.ts";

export type MailArrival = {
  provider?: string;
  id: string;
  thread: string;
  rawThreadId?: string;
  source: string;
  receivedAt: number;
  decision: MailDecision;
  subject?: string;
  sender?: string;
  rfcMessageId?: string;
  icalUid?: string;
  matches?: import("../interfaces/incoming-email.ts").EmailRuleMatch[];
  since: number;
};

export type EmailComposeReviewContext = {
  account: string;
  generation: string;
  mailComposeAuthorized: boolean;
  mailCapabilities: MailCapabilities;
};

type Entry = {
  provider: string;
  id: string;
  thread: string;
  item: string;
  title: string;
  mode: string;
  due: number | null;
  sourceTime: number;
  source: string;
};

function normalizeDue(due: MailAction["due"]): Task["due"] | undefined {
  if (!due) return undefined;
  if (typeof due === "string") return { type: "day", date: due };
  return due;
}

export class MailAttention {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly inbox: AgentInbox,
    private readonly workspace: AgentsWorkspace,
    private readonly reminders: PlannerReminders,
    private readonly owner: () => string | undefined,
    private readonly commit: CommitTaskWrite,
    private readonly emailRoutines: EmailRoutines,
    private readonly emailLedger?: EmailIntakeLedger,
    private readonly calendarStatus: (id: string) => CalendarLinkStatus = () => "unlinked",
    private readonly hasEnabledSubtype: (typeId: string, kind: Task["kind"]) => boolean = () => false,
    private readonly emailComposeContext?: () => Promise<EmailComposeReviewContext | null>,
  ) {}

  private get sql() {
    return this.storage.sql;
  }

  private consentKey(provider: string) {
    return provider === "gmail" ? "gmail-analysis-start" : "email-analysis/" + provider;
  }

  epoch(provider: string) {
    return this.storage.kv.get<number>(this.consentKey(provider));
  }

  consent(since: number | null, provider = "gmail") {
    const key = this.consentKey(provider);
    if ((this.epoch(provider) ?? null) === since) return;
    this.reminders.runs.revokeSource(provider);
    if (provider === "gmail") this.reminders.runs.revokeSubscriptions("email.received");
    if (since === null) this.storage.kv.delete(key);
    else this.storage.kv.put(key, since);
    const scopedItems = `SELECT a.item FROM gmail_attention a LEFT JOIN email_receipt_source s ON s.receipt=a.id
      WHERE coalesce(s.provider,'gmail')=?`;
    this.sql.exec(`UPDATE gmail_attention SET due=NULL WHERE due IS NOT NULL AND item IN (${scopedItems})`, provider);
    this.sql.exec(`UPDATE agent_inbox SET status='stale' WHERE status='pending' AND id IN (${scopedItems})`, provider);
    this.sql.exec(
      `DELETE FROM agent_delivery WHERE type IN ('gmail_attention','email_attention') AND receipt IS NULL
      AND (json_extract(attributes,'$.itemId') IN (${scopedItems}) OR (?='gmail' AND type='gmail_attention' AND json_extract(attributes,'$.itemId') IS NULL))`,
      provider,
      provider,
    );
    this.sql.exec(`DELETE FROM workspace_push WHERE noticeId IN (${scopedItems})`, provider);
  }

  nextDue() {
    if (this.reminders.settings().paused || !this.owner()) return null;
    return this.sql.exec<{ n: number | null }>("SELECT min(due) n FROM gmail_attention").one().n;
  }

  context(thread: string, provider = "gmail") {
    const prior = this.sql
      .exec<{ item: string; title: string; status: string }>(
        "SELECT a.item,a.title,i.status FROM gmail_attention a JOIN agent_inbox i ON i.id=a.item LEFT JOIN email_receipt_source s ON s.receipt=a.id WHERE a.thread=? AND coalesce(s.provider,'gmail')=? ORDER BY sourceTime DESC LIMIT 12",
        thread,
        provider,
      )
      .toArray();
    const settings = this.reminders.settings();
    const upcoming = this.sql
      .exec<{ document: string }>(
        `SELECT document FROM task WHERE json_extract(document,'$.status')='planned' AND coalesce(json_extract(document,'$.schedule.start'),json_extract(document,'$.schedule.date'),json_extract(document,'$.due.date'),json_extract(document,'$.due.at')) BETWEEN ? AND ? ORDER BY coalesce(json_extract(document,'$.schedule.start'),json_extract(document,'$.schedule.date'),json_extract(document,'$.due.date'),json_extract(document,'$.due.at')) LIMIT 32`,
        new Date(Date.now() - 86400000).toISOString().slice(0, 10),
        new Date(Date.now() + 14 * 86400000).toISOString(),
      )
      .toArray()
      .map(({ document }) => {
        const { id, title, kind, schedule, due, meeting } = JSON.parse(document) as Task;
        return { id, title, kind, schedule, due, ...(meeting && { meeting }) };
      });
    return { now: new Date().toISOString(), timeZone: settings.timeZone, prior, upcoming };
  }

  private buildCreateSteps(
    taskId: string,
    action: MailAction,
    captureDate: string,
    deadlineEventId?: string,
  ): InboxCommand[] {
    const kind = action.kind ?? "task";
    const due = normalizeDue(action.due);
    const requestBody: Record<string, unknown> = {
      id: taskId,
      kind,
      title: action.title,
      ...(action.schedule && { schedule: action.schedule }),
      ...(due && { due }),
      ...(action.durationMinutes != null && { durationMinutes: action.durationMinutes }),
      ...(action.meeting && kind === "event" && { meeting: action.meeting }),
      ...(action.reminder && { reminder: action.reminder }),
      ...(deadlineEventId && kind === "task" && { deadlineEventId }),
    };
    const steps: InboxCommand[] = [
      {
        operation: "createTask",
        method: "POST",
        url: "https://planner.internal/api/tasks",
        args: { requestBody },
        captureDate,
      },
    ];
    if (action.subtype && this.hasEnabledSubtype(action.subtype.typeId, kind)) {
      steps.push({
        operation: "writeTaskSubtype",
        method: "PUT",
        url: `https://planner.internal/api/tasks/${taskId}/subtypes/${action.subtype.typeId}`,
        args: {
          id: taskId,
          typeId: action.subtype.typeId,
          requestBody: { revision: null, data: action.subtype.data },
        },
      });
    }
    return steps;
  }

  private buildUpdateCommand(saved: Task, action: MailAction): InboxCommand | null {
    const isCancelOrComplete =
      action.withdraw || action.op === "cancel" || action.op === "complete";
    if (isCancelOrComplete) {
      if (saved.kind === "event" && (action.op === "cancel" || action.withdraw)) {
        return {
          operation: "updateTask",
          method: "PATCH",
          url: "https://planner.internal/api/tasks/" + saved.id,
          args: {
            id: saved.id,
            requestBody: { revision: saved.revision, schedule: null, due: null },
          },
        };
      }
      return {
        operation: "updateTask",
        method: "PATCH",
        url: "https://planner.internal/api/tasks/" + saved.id,
        args: {
          id: saved.id,
          requestBody: { revision: saved.revision, status: action.withdraw || action.op === "cancel" ? "cancelled" : "completed" },
        },
      };
    }

    const patch: Record<string, unknown> = { revision: saved.revision };
    const due = normalizeDue(action.due);
    if (action.title && action.title !== saved.title) patch.title = action.title;
    if (action.schedule !== undefined && action.schedule !== null) {
      if (JSON.stringify(action.schedule) !== JSON.stringify(saved.schedule))
        patch.schedule = action.schedule;
    }
    if (due !== undefined) {
      if (JSON.stringify(due) !== JSON.stringify(saved.due)) patch.due = due;
    }
    if (action.durationMinutes != null && action.durationMinutes !== saved.durationMinutes) {
      patch.durationMinutes = action.durationMinutes;
    }
    if (action.meeting && saved.kind === "event") {
      const merged = { ...(saved.meeting ?? {}), ...action.meeting };
      if (JSON.stringify(merged) !== JSON.stringify(saved.meeting ?? {})) patch.meeting = merged;
    }
    if (action.reminder !== undefined && action.reminder !== null) {
      if (JSON.stringify(action.reminder) !== JSON.stringify(saved.reminder))
        patch.reminder = action.reminder;
    }

    // Preserve legacy prior-based update behavior if only title/due was supplied.
    if (Object.keys(patch).length === 1 && action.prior) {
      patch.title = action.title;
      if (due) patch.due = due;
    }
    if (Object.keys(patch).length <= 1) return null;

    return {
      operation: "updateTask",
      method: "PATCH",
      url: "https://planner.internal/api/tasks/" + saved.id,
      args: { id: saved.id, requestBody: patch },
    };
  }

  async receive(
    mail: MailArrival,
    authorized = () => true,
    explanation?: string,
    onPublish?: () => void,
  ) {
    const provider = mail.provider ?? "gmail";
    const current = () => this.epoch(provider) === mail.since && authorized();
    if (!authorized()) throw new Error("Gmail routine changed before publication.");
    if (!current() || mail.receivedAt < mail.since) return;
    if (
      provider === "gmail" &&
      mail.matches?.length &&
      (await this.emailRoutines.queue(
        mail.matches,
        {
          messageId: mail.id,
          thread: mail.thread,
          source: mail.source,
          receivedAt: mail.receivedAt,
          since: mail.since,
          subject: mail.subject ?? "",
        },
        this.commit,
      ))
    )
      return true;
    if (mail.decision.mode === "quiet") return;

    const owner = this.owner();
    const settings = this.reminders.settings();
    const captureDate = Temporal.Now.plainDateISO(settings.timeZone).toString();
    const recordSource = (disposition: string) => {
      this.emailLedger?.recordSource({
        provider,
        id: mail.id,
        thread: mail.thread,
        rfcMessageId: mail.rfcMessageId,
        icalUid: mail.icalUid,
        sender: mail.sender,
        subject: mail.subject,
        evidence: mail.decision.evidence,
        sourceUrl: mail.source,
        receivedAt: mail.receivedAt,
        disposition,
      });
    };

    const insertAttention = (
      key: string,
      item: string,
      title: string,
      old?: Entry,
      priorStatus?: string,
    ) => {
      if (!current()) throw new Error("Gmail analysis changed.");
      onPublish?.();
      if (old && priorStatus && this.inbox.get(old.item).status !== priorStatus)
        throw new Error("The commitment changed during triage.");
      if (old && priorStatus === "pending") {
        this.sql.exec(
          "UPDATE agent_inbox SET status='stale' WHERE id=? AND status='pending'",
          old.item,
        );
        this.sql.exec("UPDATE gmail_attention SET due=NULL WHERE item=?", old.item);
      }
      const now = Date.now();
      const liveSettings = this.reminders.settings();
      const due =
        mail.decision.mode === "digest"
          ? nextDaily(liveSettings.dayTime, liveSettings.timeZone, now)
          : now;
      this.sql.exec(
        "INSERT OR IGNORE INTO gmail_attention VALUES(?,?,?,?,?,?,?,?)",
        key,
        mail.thread,
        item,
        title,
        mail.decision.mode,
        afterQuiet(due, liveSettings),
        mail.receivedAt,
        mail.source,
      );
      this.sql.exec(
        "INSERT OR IGNORE INTO email_receipt_source(receipt,provider) VALUES(?,?)",
        key,
        provider,
      );
    };

    const formatBody = (extra?: string) =>
      [explanation, extra, mail.decision.conflictNote, mail.decision.evidence]
        .filter(Boolean)
        .join("\n\n");
    const emailMeta = {
      ...(mail.sender && { sender: mail.sender }),
      ...(mail.subject && { subject: mail.subject }),
      provider,
    };

    // 1. Clarifying question (no direct actions yet).
    if (!mail.decision.actions.length && mail.decision.question) {
      const q = mail.decision.question;
      const key = await stableInboxKey(
        provider === "gmail" ? [mail.id, "q"] : [provider, mail.id, "q"],
      );
      const item = "mail-" + key;
      if (this.sql.exec("SELECT 1 FROM gmail_attention WHERE id=?", key).toArray().length) {
        if (onPublish) await this.commit(() => { if (current()) onPublish(); });
        return;
      }
      await this.commit(() => {
        recordSource("question");
        this.inbox.publish(
          "question",
          {
            id: item,
            title: q.title,
            body: formatBody(q.body),
            choices: q.choices,
            source: mail.source,
            emailMeta,
          },
          owner,
        );
        insertAttention(key, item, q.title);
      });
      return;
    }

    // 1b. Outbound email draft / reply proposal (calendar-aware or Playbook-triggered).
    if (mail.decision.emailReply && provider === "gmail") {
      const reply = mail.decision.emailReply;
      const replyKey = await stableInboxKey(["gmail-reply", mail.id]);
      if (!this.sql.exec("SELECT 1 FROM gmail_attention WHERE id=?", replyKey).toArray().length) {
        const composeCtx = await this.emailComposeContext?.();
        const caps = composeCtx?.mailCapabilities ?? defaultMailCapabilities;
        const canCompose = Boolean(
          composeCtx?.mailComposeAuthorized && (caps.draft || caps.send),
        );
        if (canCompose && composeCtx) {
          const effectiveMode: "draft" | "send" =
            reply.mode === "send" && caps.send ? "send" : "draft";
          const op = effectiveMode === "draft" ? "createEmailDraft" : "sendEmailReply";
          const cc = reply.cc ?? [];
          const newRecipients = computeNewRecipients(reply.to, cc, [
            ...(mail.sender ? [mail.sender] : []),
            composeCtx.account,
          ]);
          const title =
            (effectiveMode === "draft" ? "Save Gmail draft: " : "Reply via Gmail: ") +
            reply.subject;
          const emailPreview: InboxEmailPreview = {
            account: composeCtx.account,
            mode: effectiveMode,
            to: reply.to,
            cc,
            subject: reply.subject,
            body: reply.body,
            ...(mail.rawThreadId && { threadId: mail.rawThreadId }),
            ...(mail.rfcMessageId && { inReplyTo: mail.rfcMessageId }),
            newRecipients,
            allowSend: caps.send,
          };
          const created = await this.inbox.external({
            id: replyKey,
            operation: op,
            effect: effectiveMode === "draft" ? "external-draft" : "external",
            args: {
              kind: "gmail",
              generation: composeCtx.generation,
              account: composeCtx.account,
              action: {
                op,
                to: reply.to,
                cc,
                subject: reply.subject,
                body: reply.body,
                ...(mail.rawThreadId && { threadId: mail.rawThreadId }),
                ...(mail.rfcMessageId && { inReplyTo: mail.rfcMessageId }),
                newRecipients,
              },
            },
            title,
            body: formatBody(
              effectiveMode === "draft"
                ? "Prepared a Gmail draft based on your calendar and memory."
                : "Prepared a reply for your review before sending.",
            ),
            changes: [
              { field: "Google account", before: composeCtx.account, after: composeCtx.account },
              {
                field: effectiveMode === "draft" ? "Gmail draft" : "Gmail reply",
                before: null,
                after: { to: reply.to, ...(cc.length ? { cc } : {}), subject: reply.subject },
              },
            ],
            conversation: owner,
            submission: mail.id,
            origin: "email",
            emailMeta,
            emailPreview,
          });
          await this.commit(() => {
            recordSource("proposed");
            insertAttention(replyKey, created.id, title);
          });
        } else {
          const item = "mail-" + replyKey;
          const title = `Suggested reply: ${reply.subject}`;
          await this.commit(() => {
            recordSource("notified");
            this.inbox.publish(
              "notification",
              {
                id: item,
                title,
                body: formatBody(
                  `Enable Gmail drafting in Settings → Agents to save or send directly.\n\nDraft to ${reply.to.join(", ")}:\n${reply.body}`,
                ),
                source: mail.source,
                emailMeta,
              },
              owner,
            );
            insertAttention(replyKey, item, title);
          });
        }
      }
      if (!mail.decision.actions.length) return;
    }

    // 2. Compound linked creation group (deadlineEventIndex / prerequisiteOfIndex).
    const rawActions = mail.decision.actions;
    const hasCompoundLinks =
      rawActions.length > 1 &&
      rawActions.some(
        (a) =>
          (a.deadlineEventIndex != null && a.deadlineEventIndex < rawActions.length) ||
          (a.prerequisiteOfIndex != null && a.prerequisiteOfIndex < rawActions.length),
      ) &&
      rawActions.every(
        (a) => !a.targetTaskId && !a.prior && !a.withdraw && (a.op ?? "create") === "create",
      );

    if (hasCompoundLinks) {
      const groupKey = await stableInboxKey(
        provider === "gmail" ? [mail.id, "group"] : [provider, mail.id, "group"],
      );
      const item = "mail-" + groupKey;
      if (this.sql.exec("SELECT 1 FROM gmail_attention WHERE id=?", groupKey).toArray().length) {
        if (onPublish) await this.commit(() => { if (current()) onPublish(); });
        return;
      }
      const ids = await Promise.all(
        rawActions.map(async (_, idx) =>
          digestUuid(
            await stableInboxKey(
              provider === "gmail" ? [mail.id, idx] : [provider, mail.id, idx],
            ),
          ),
        ),
      );
      // Create referenced deadline/target events before their linked tasks.
      const order = rawActions
        .map((_, idx) => idx)
        .sort((a, b) => {
          const aDep = rawActions[a].deadlineEventIndex != null ? 1 : 0;
          const bDep = rawActions[b].deadlineEventIndex != null ? 1 : 0;
          return aDep - bDep || a - b;
        });
      const steps: InboxCommand[] = [];
      for (const idx of order) {
        const act = rawActions[idx];
        const deadlineEventId =
          act.deadlineEventIndex != null && act.deadlineEventIndex !== idx
            ? ids[act.deadlineEventIndex]
            : undefined;
        steps.push(...this.buildCreateSteps(ids[idx], act, captureDate, deadlineEventId));
      }
      for (const [idx, act] of rawActions.entries()) {
        if (act.prerequisiteOfIndex != null && act.prerequisiteOfIndex !== idx) {
          const toId = ids[act.prerequisiteOfIndex];
          if (toId) {
            steps.push({
              operation: "addDependency",
              method: "PUT",
              url: `https://planner.internal/api/dependencies/${ids[idx]}/${toId}`,
              args: { from: ids[idx], to: toId },
            });
          }
        }
      }
      const title = mail.decision.summary || rawActions[0].title;
      const body = formatBody();
      await this.inbox.request(
        item,
        { operation: "proposeChanges", args: {}, steps },
        { conversation: owner, submission: mail.id, origin: "email" },
        { title, body, source: mail.source, emailMeta },
        () => {
          recordSource("proposed");
          this.emailLedger?.linkInboxItem(item, provider, mail.id, "created");
          insertAttention(groupKey, item, title);
        },
      );
      return;
    }

    // 3. Individual actions (or single standalone notification).
    const actions: Array<MailAction | null> = rawActions.length ? rawActions : [null];
    for (const [index, action] of actions.entries()) {
      const key = await stableInboxKey(
        provider === "gmail" ? [mail.id, index] : [provider, mail.id, index],
      );
      const item = "mail-" + key;
      if (this.sql.exec("SELECT 1 FROM gmail_attention WHERE id=?", key).toArray().length) {
        if (onPublish) await this.commit(() => { if (current()) onPublish(); });
        continue;
      }

      const old = action?.prior
        ? this.sql
            .exec<Entry>(
              "SELECT a.* FROM gmail_attention a LEFT JOIN email_receipt_source s ON s.receipt=a.id WHERE a.thread=? AND a.item=? AND a.sourceTime<=? AND coalesce(s.provider,'gmail')=?",
              mail.thread,
              action.prior,
              mail.receivedAt,
              provider,
            )
            .toArray()[0]
        : undefined;
      const prior = old ? this.inbox.published(old.item) : undefined;
      if (prior && ["rejected", "stale"].includes(prior.status)) continue;

      const title = action?.title ?? mail.decision.summary;
      if (!title) continue;

      let taskId = action?.targetTaskId ?? digestUuid(key);
      if (!action?.targetTaskId && prior && old) {
        const previous = this.sql
          .exec<{ id: string | null }>(
            `SELECT coalesce(json_extract(document,'$.command.args.requestBody.id'),json_extract(document,'$.command.args.id')) AS id FROM agent_inbox WHERE id=?`,
            old.item,
          )
          .one();
        if (previous.id) taskId = previous.id;
      }

      const savedRow =
        action &&
        this.sql
          .exec<{ document: string }>("SELECT document FROM task WHERE id=?", taskId)
          .toArray()[0];
      const saved = savedRow ? (JSON.parse(savedRow.document) as Task) : undefined;

      // Standalone notification OR withdrawal without an applied local target (MailWithdrawal invariant).
      const isWithdrawalWithoutTarget =
        !!action &&
        (action.withdraw || action.op === "cancel" || action.op === "complete") &&
        (!saved || (!!action.prior && prior?.status !== "applied"));

      if (!action || isWithdrawalWithoutTarget) {
        const body = formatBody();
        await this.commit(() => {
          recordSource("notified");
          this.inbox.publish("notification", { id: item, title, body, source: mail.source, emailMeta }, owner);
          insertAttention(key, item, title, old, prior?.status);
        });
        continue;
      }

      // Google-imported event guard: imported calendar events cannot be edited locally.
      if (saved && this.calendarStatus(saved.id) === "imported") {
        const calUrl = saved.meeting?.sourceUrl;
        const noticeTitle = `Google Calendar event updated · ${title}`;
        const noticeBody = formatBody(
          [
            `"${saved.title}" is imported from Google Calendar. Edit its title or time directly in Google Calendar.`,
            calUrl ? `Google Calendar: ${calUrl}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
        );
        await this.commit(() => {
          recordSource("notified");
          this.inbox.publish(
            "notification",
            { id: item, title: noticeTitle, body: noticeBody, taskId: saved.id, source: mail.source, emailMeta },
            owner,
          );
          insertAttention(key, item, noticeTitle, old, prior?.status);
        });
        continue;
      }

      // Published calendar event cancellation guard (avoid 409 trying to null schedule while linked).
      if (
        saved &&
        saved.kind === "event" &&
        (action.op === "cancel" || action.withdraw) &&
        this.calendarStatus(saved.id) === "linked"
      ) {
        const noticeTitle = `Event canceled · ${saved.title}`;
        const noticeBody = formatBody(
          `"${saved.title}" is synced to your 2do Google Calendar. Open its inspector to unlink or delete both copies.`,
        );
        await this.commit(() => {
          recordSource("notified");
          this.inbox.publish(
            "notification",
            { id: item, title: noticeTitle, body: noticeBody, taskId: saved.id, source: mail.source, emailMeta },
            owner,
          );
          insertAttention(key, item, noticeTitle, old, prior?.status);
        });
        continue;
      }

      const body = formatBody();
      let command: InboxCommand | null;
      const role: "created" | "amended" = saved ? "amended" : "created";

      if (saved) {
        command = this.buildUpdateCommand(saved, action);
        if (!command) continue;
      } else {
        const steps = this.buildCreateSteps(taskId, action, captureDate);
        command =
          steps.length === 1
            ? steps[0]
            : { operation: "proposeChanges", args: {}, steps };
      }

      await this.inbox.request(
        item,
        command,
        { conversation: owner, submission: mail.id, origin: "email" },
        { title, body, source: mail.source, emailMeta, ...(saved && { taskId: saved.id }) },
        () => {
          recordSource("proposed");
          this.emailLedger?.linkInboxItem(item, provider, mail.id, role);
          insertAttention(key, item, title, old, prior?.status);
        },
      );
    }
  }

  deliver() {
    const now = Date.now(),
      settings = this.reminders.settings();
    if (settings.paused || !this.owner()) return;
    const rows = this.sql
      .exec<Entry>(
        "SELECT a.*,coalesce(s.provider,'gmail') AS provider FROM gmail_attention a LEFT JOIN email_receipt_source s ON s.receipt=a.id WHERE a.due<=? ORDER BY a.due,a.id LIMIT 24",
        now,
      )
      .toArray();
    if (!rows.length) return;
    const quiet = afterQuiet(now, settings);
    if (quiet > now) {
      this.sql.exec("UPDATE gmail_attention SET due=? WHERE due<=?", quiet, now);
      return;
    }
    const batch =
      rows[0].mode === "digest"
        ? rows.filter((r) => r.mode === "digest" && r.provider === rows[0].provider)
        : [rows[0]];
    const visible = batch.filter((r) =>
      ["pending", "published", "applied"].includes(this.inbox.get(r.item).status),
    );
    for (const r of batch) this.sql.exec("UPDATE gmail_attention SET due=NULL WHERE id=?", r.id);
    if (!visible.length) return;
    const first = visible[0],
      id = first.provider + "/" + first.id;
    for (const r of visible) this.workspace.link("me", r.item);
    this.workspace.enqueue(
      id,
      "me",
      first.provider === "gmail" ? "gmail_attention" : "email_attention",
      JSON.stringify(visible.map((r) => ({ title: r.title, itemId: r.item }))),
      { itemId: first.item, mode: first.mode },
    );
    this.reminders.queueWorkspacePush(first.item, now);
  }
}
