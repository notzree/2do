import type { AgentsWorkspace } from "./agents-workspace.ts";
import type { AgentInbox } from "./agent-inbox.ts";
import { afterQuiet, nextDaily, type PlannerReminders } from "./reminders.ts";
import type { MailDecision } from "../connectors/mail-triage.ts";
import type { Task } from "../interfaces/plan.ts";
import { digestUuid, stableInboxKey } from "./agent-keys.ts";
import type { CommitTaskWrite } from "../interfaces/database.ts";

export type MailArrival = {
  id: string;
  thread: string;
  source: string;
  receivedAt: number;
  decision: MailDecision;
  since: number;
};
type Entry = {
  id: string;
  thread: string;
  item: string;
  title: string;
  mode: string;
  due: number | null;
  sourceTime: number;
  source: string;
};
export class MailAttention {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly inbox: AgentInbox,
    private readonly workspace: AgentsWorkspace,
    private readonly reminders: PlannerReminders,
    private readonly owner: () => string | undefined,
    private readonly commit: CommitTaskWrite,
  ) {}
  private get sql() {
    return this.storage.sql;
  }
  consent(since: number | null) {
    const old = this.storage.kv.get<number>("gmail-analysis-start");
    if (old === since) return;
    if (since === null) this.storage.kv.delete("gmail-analysis-start");
    else this.storage.kv.put("gmail-analysis-start", since);
    this.sql.exec("UPDATE gmail_attention SET due=NULL WHERE due IS NOT NULL");
    this.sql.exec(
      "UPDATE agent_inbox SET status='stale' WHERE status='pending' AND id IN (SELECT item FROM gmail_attention)",
    );
    this.sql.exec("DELETE FROM agent_delivery WHERE type='gmail_attention' AND receipt IS NULL");
    this.sql.exec(
      "DELETE FROM workspace_push WHERE noticeId IN (SELECT item FROM gmail_attention)",
    );
  }
  nextDue() {
    if (this.reminders.settings().paused || !this.owner()) return null;
    return this.sql.exec<{ n: number | null }>("SELECT min(due) n FROM gmail_attention").one().n;
  }
  context(thread: string) {
    const prior = this.sql
      .exec<{ item: string; title: string; status: string }>(
        "SELECT a.item,a.title,i.status FROM gmail_attention a JOIN agent_inbox i ON i.id=a.item WHERE a.thread=? ORDER BY sourceTime DESC LIMIT 12",
        thread,
      )
      .toArray();
    const settings = this.reminders.settings();
    const upcoming = this.sql
      .exec<{ document: string }>(
        `SELECT document FROM task WHERE json_extract(document,'$.completed')=0 AND coalesce(json_extract(document,'$.schedule.start'),json_extract(document,'$.schedule.date'),json_extract(document,'$.due.date'),json_extract(document,'$.due.at')) BETWEEN ? AND ? ORDER BY coalesce(json_extract(document,'$.schedule.start'),json_extract(document,'$.schedule.date'),json_extract(document,'$.due.date'),json_extract(document,'$.due.at')) LIMIT 32`,
        new Date(Date.now() - 86400000).toISOString().slice(0, 10),
        new Date(Date.now() + 14 * 86400000).toISOString(),
      )
      .toArray()
      .map(({ document }) => {
        const { title, schedule, due } = JSON.parse(document) as Task;
        return { title, schedule, due };
      });
    return { now: new Date().toISOString(), timeZone: settings.timeZone, prior, upcoming };
  }
  async receive(mail: MailArrival) {
    const current = () => this.storage.kv.get<number>("gmail-analysis-start") === mail.since;
    if (!current() || mail.receivedAt < mail.since || mail.decision.mode === "quiet") return;
    const owner = this.owner();
    const actions = mail.decision.actions.length ? mail.decision.actions : [null];
    for (const [index, action] of actions.entries()) {
      const key = await stableInboxKey([mail.id, index]);
      const item = "mail-" + key;
      if (this.sql.exec("SELECT 1 FROM gmail_attention WHERE id=?", key).toArray().length) continue;
      const old = action?.prior
        ? this.sql
            .exec<Entry>(
              "SELECT * FROM gmail_attention WHERE thread=? AND item=? AND sourceTime<=?",
              mail.thread,
              action.prior,
              mail.receivedAt,
            )
            .toArray()[0]
        : undefined;
      const prior = old ? this.inbox.published(old.item) : undefined;
      if (prior && ["rejected", "stale"].includes(prior.status)) continue;
      const title = action?.title ?? mail.decision.summary;
      const body = mail.decision.evidence;
      if (!title) continue;
      const publish = () => {
        if (!current()) throw new Error("Gmail analysis changed.");
        if (old && prior && this.inbox.get(old.item).status !== prior.status)
          throw new Error("The commitment changed during triage.");
        if (old && prior?.status === "pending") {
          this.sql.exec(
            "UPDATE agent_inbox SET status='stale' WHERE id=? AND status='pending'",
            old.item,
          );
          this.sql.exec("UPDATE gmail_attention SET due=NULL WHERE item=?", old.item);
        }
        const now = Date.now(),
          settings = this.reminders.settings();
        const due =
          mail.decision.mode === "digest"
            ? nextDaily(settings.dayTime, settings.timeZone, now)
            : now;
        this.sql.exec(
          "INSERT OR IGNORE INTO gmail_attention VALUES(?,?,?,?,?,?,?,?)",
          key,
          mail.thread,
          item,
          title,
          mail.decision.mode,
          afterQuiet(due, settings),
          mail.receivedAt,
          mail.source,
        );
      };
      let taskId = digestUuid(key);
      if (prior && old) {
        const previous = this.sql
          .exec<{ id: string | null }>(
            `SELECT coalesce(json_extract(document,'$.command.args.requestBody.id'),json_extract(document,'$.command.args.id')) AS id FROM agent_inbox WHERE id=?`,
            old.item,
          )
          .one();
        if (previous.id) taskId = previous.id;
      }
      const saved = action && this.sql
        .exec<{ document: string }>("SELECT document FROM task WHERE id=?", taskId)
        .toArray()[0];
      if (!action || (action.withdraw && (prior?.status !== "applied" || !saved))) {
        await this.commit(() => {
          this.inbox.publish("notification", { id: item, title, body, source: mail.source }, owner);
          publish();
        });
        continue;
      }
      const due = action.due ? { type: "day", date: action.due } : undefined;
      const command = saved
        ? {
            operation: "updateTask",
            method: "PATCH",
            url: "https://planner.internal/api/tasks/" + taskId,
            args: {
              id: taskId,
              requestBody: {
                revision: (JSON.parse(saved.document) as Task).revision,
                ...(action.withdraw ? { completed: true } : { title, due }),
              },
            },
          }
        : {
            operation: "createTask",
            method: "POST",
            url: "https://planner.internal/api/tasks",
            args: { requestBody: { id: taskId, title, due } },
          };
      await this.inbox.request(
        item,
        command,
        { conversation: owner },
        { title, body, source: mail.source },
        publish,
      );
    }
  }
  deliver() {
    const now = Date.now(),
      settings = this.reminders.settings();
    if (settings.paused || !this.owner()) return;
    const rows = this.sql
      .exec<Entry>("SELECT * FROM gmail_attention WHERE due<=? ORDER BY due,id LIMIT 24", now)
      .toArray();
    if (!rows.length) return;
    const quiet = afterQuiet(now, settings);
    if (quiet > now) {
      this.sql.exec("UPDATE gmail_attention SET due=? WHERE due<=?", quiet, now);
      return;
    }
    const batch = rows[0].mode === "digest" ? rows.filter((r) => r.mode === "digest") : [rows[0]];
    const visible = batch.filter((r) =>
      ["pending", "published"].includes(this.inbox.get(r.item).status),
    );
    for (const r of batch) this.sql.exec("UPDATE gmail_attention SET due=NULL WHERE id=?", r.id);
    if (!visible.length) return;
    const first = visible[0],
      id = "gmail/" + first.id;
    for (const r of visible) this.workspace.link("me", r.item);
    this.workspace.enqueue(
      id,
      "me",
      "gmail_attention",
      JSON.stringify(visible.map((r) => ({ title: r.title, itemId: r.item }))),
      { itemId: first.item, mode: first.mode },
    );
    this.reminders.queueWorkspacePush(first.item, now);
  }
}
