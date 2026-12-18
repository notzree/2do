import { routineEventKind } from "../interfaces/reminders.ts";
import {
  afterQuietHours, previewReminder, relativeAnchor, reminderGrace as grace, type ReminderClock,
} from "../interfaces/reminder-clock.ts";
import type { RoutineEvent } from "../interfaces/agent-events.ts";
import { RoutineRuns } from "./routine-runs.ts";
import { Temporal } from "@js-temporal/polyfill";
import type { CommitTaskWrite, PlannerDatabase } from "../interfaces/database.ts";
import type { Task } from "../interfaces/plan.ts";
import type {
  ReminderInput,
  ReminderSettings,
  ReminderSubscription,
} from "../interfaces/reminders.ts";
import { migrateReminders } from "../db/reminders.ts";
import { itemReminderRows } from "../db/reminder-indicators.ts";
import type { ReminderIndicator } from "../interfaces/planning.ts";
import { dispatchReminderBrief } from "../agents/dispatch-reminder-brief.ts";
import { PlannerError } from "./planner.ts";
import { pushPublicKey, sendReminderPush, type ReminderPushEnv } from "./reminder-push.ts";

const minute = 60_000;
const batch = 32;
const settingsKey = "reminders:settings";
const defaults: ReminderSettings = {
  paused: false,
  timeZone: "UTC",
  quietStart: null,
  quietEnd: null,
  dayTime: "09:00",
};
type RuleRow = { id: string; document: string; generation: string; scanAfter: string | null };
type Slot = {
  ruleId: string;
  slot: string;
  taskId: string | null;
  anchor: number;
  due: number | null;
};
type Notice = {
  id: string;
  ruleId: string;
  generation: string;
  taskId: string | null;
  anchor: number;
  expires: number;
  title: string;
  body: string;
  snooze: number | null;
  action: string | null;
};
type BriefTask = {
  title: string;
  due: string | null;
  start: string | null;
  blocked: number;
  id: string;
};
type BriefJob = {
  id: string;
  ruleId: string;
  anchor: number;
  snapshot: string;
  due: number;
  deadline: number;
};
type DeviceJob = { workspace:number; noticeId: string; deviceId: string; attempt: number; document: string };
type InboxNotification = {
  id: string;
  title: string;
  body: string;
  taskId?: string;
  reminderId?: string;
};

function zoned(at: number, zone: string) {
  return Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
}
function civilTime(day: Temporal.PlainDate | string, time: string, zone: string) {
  return Temporal.PlainDate.from(day).toZonedDateTime({ timeZone: zone, plainTime: time })
    .epochMilliseconds;
}
export function nextDaily(time: string, zone: string, now: number) {
  const day = zoned(now, zone).toPlainDate();
  const today = civilTime(day, time, zone);
  return today > now ? today : civilTime(day.add({ days: 1 }), time, zone);
}

const plannerClock: ReminderClock = {
  local(at, zone) {
    const local = zoned(at, zone);
    return { day: local.toPlainDate().toString(), time: local.toPlainTime().toString().slice(0, 5) };
  },
  instant(day, time, zone, days = 0, disambiguation = "compatible") {
    return Temporal.PlainDate.from(day).add({ days }).toPlainDateTime(time)
      .toZonedDateTime(zone, { disambiguation }).epochMilliseconds;
  },
};

export function afterQuiet(at: number, settings: ReminderSettings): number {
  return afterQuietHours(at, settings, plannerClock);
}

function taskAnchor(rule: ReminderInput, task: Task | undefined, settings: ReminderSettings) {
  if ((task && task.status !== "planned") || (rule.taskId && !task)) return null;
  const trigger = rule.trigger;
  if (trigger.kind === "at") return Date.parse(trigger.at);
  if (trigger.kind === "daily" || routineEventKind(trigger) || !task) return null;
  if (trigger.kind === "due-tasks" && (task.deadlineEventId || task.reminder !== undefined || settings.deadlineLead != null)) return null;
  return relativeAnchor(task, trigger.kind === "before" ? trigger.anchor : "due", settings, plannerClock);
}

function lead(rule: Pick<ReminderInput, "trigger">) {
  return "minutes" in rule.trigger ? rule.trigger.minutes * minute : 0;
}

function deliveryState(
  rule: Pick<ReminderInput, "trigger" | "enabled">,
  settings: ReminderSettings,
  nextAt: number | null,
  anchor?: number | null,
) {
  const deliver = nextAt === null ? null : afterQuiet(nextAt, settings);
  const expired = anchor != null && deliver !== null && deliver > anchor + (lead(rule) ? 0 : grace);
  const deliveryNote = !rule.enabled || settings.paused ? "Paused" :
    expired ? "Quiet hours cover this occurrence" : undefined;
  return { ...(deliveryNote && { deliveryNote }), nextAt: deliveryNote ? null : deliver };
}

export class PlannerReminders {
  private readonly sql: SqlStorage;
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly db: PlannerDatabase,
    private readonly publish: (input: InboxNotification) => void,
    private readonly env: ReminderPushEnv,
    private readonly scope: string,
    private readonly synthesize = dispatchReminderBrief,
    private readonly admitRoutine = async (
      owner: string,
      id: string,
      instruction: string,
      day: string,
      zone: string,
      event?: RoutineEvent,
      admissionKey = id,
    ) => {
      const { dispatchRoutine } = await import("../agents/dispatch-routine.ts");
      await dispatchRoutine(owner, id, instruction, day, zone, event, admissionKey);
    },
    readonly runs = new RoutineRuns(storage.sql),
  ) {
    this.sql = storage.sql;
  }

  migrate() {
    this.storage.transactionSync(() => migrateReminders(this.sql));
  }
  settings(): ReminderSettings {
    return this.storage.kv.get<ReminderSettings>(settingsKey) ?? defaults;
  }

  private row(id: string) {
    return this.sql.exec<RuleRow>("SELECT * FROM reminder_rule WHERE id=?", id).toArray()[0];
  }

  preview(taskId: string, anchor: "start" | "due", minutes: number, now = Date.now()) {
    const task = this.db.task(taskId);
    if (!task) throw new PlannerError(404, "Task not found.");
    return previewReminder(task, { anchor, minutes }, this.settings(), plannerClock, now);
  }

  rule(id: string) {
    const row = this.row(id);
    if (!row) return null;
    const { nextAt } = this.sql
      .exec<{ nextAt: number | null }>(
        "SELECT min(t) AS nextAt FROM (SELECT min(due) t FROM reminder_slot WHERE ruleId=? UNION ALL SELECT min(snooze) t FROM reminder_notice WHERE ruleId=?)",
        id,
        id,
      )
      .one();
    const settings = this.settings();
    const rule=JSON.parse(row.document) as ReminderInput;
    const slot=nextAt===null?undefined:this.sql.exec<{anchor:number}>("SELECT anchor FROM reminder_slot WHERE ruleId=? AND due=? ORDER BY anchor LIMIT 1",id,nextAt).toArray()[0];
    const managed = this.sql.exec("SELECT 1 FROM reminder_managed WHERE ruleId=?", id).toArray().length > 0;
    return { ...rule, id, ...(managed && { managed: true }), ...deliveryState(rule, settings, nextAt, slot?.anchor) };
  }

  private *linkedRules(ids: string[], settings: ReminderSettings) {
    for (const row of itemReminderRows(this.sql, ids)) {
      const rule = JSON.parse(row.document) as ReminderInput;
      const nextAt = row.due === null ? row.snooze : Math.min(row.due, row.snooze ?? Infinity);
      const state = deliveryState(rule, settings, nextAt, nextAt === row.due ? row.anchor : null);
      yield {
        ...rule, id: row.id, taskId: row.taskId, ...state,
        ...(row.managed && { managed: true }),
      };
    }
  }

  forTask(taskId: string) {
    if (!this.db.task(taskId)) throw new PlannerError(404, "Task not found.");
    const settings = this.settings();
    return { settings, rules: [...this.linkedRules([taskId], settings)] };
  }

  indicators(tasks: readonly Task[]): ReminderIndicator[] {
    const ids = tasks.filter(task => task.status === "planned").map(task => task.id);
    if (!ids.length) return [];
    const result = new Map<string, ReminderIndicator>();
    for (const rule of this.linkedRules(ids, this.settings())) {
      const { taskId, trigger, nextAt, deliveryNote } = rule;
      if (!rule.enabled || (!rule.managed && nextAt === null && !deliveryNote)) continue;
      if (trigger.kind !== "at" && trigger.kind !== "before") continue;
      const prior = result.get(taskId);
      if (prior && (prior.nextAt ?? Infinity) <= (nextAt ?? Infinity)) continue;
      const reminder = trigger.kind === "at" ? { anchor: "at" as const, at: trigger.at } :
        { anchor: trigger.anchor, minutes: trigger.minutes };
      result.set(taskId, { taskId, reminder, nextAt, ...(deliveryNote && { deliveryNote }) });
    }
    return [...result.values()];
  }

  // Approval previews should describe the reviewed intent and the delivery being
  // changed. A relative snooze's absolute deadline is assigned when accepted.
  reviewState(id: string, occurrence?: string) {
    const row = this.row(id);
    if (!row) return null;
    const rule = { id, ...(JSON.parse(row.document) as ReminderInput) };
    if (!occurrence) return rule;
    const target = this.sql
      .exec<{ id: string; anchor: number; action: string | null }>(
        "SELECT id, anchor, action FROM reminder_notice WHERE ruleId=? AND id=?",
        id,
        occurrence,
      )
      .toArray()[0];
    return { rule, occurrence: target ?? null };
  }

  list() {
    const settings = this.settings();
    const rows = this.sql.exec<RuleRow>("SELECT * FROM reminder_rule ORDER BY id").toArray();
    const slotNext = new Map(
      this.sql
        .exec<{ ruleId: string; due: number; anchor: number }>(
          `SELECT s.ruleId, s.due, min(s.anchor) AS anchor FROM reminder_slot s
           JOIN (SELECT ruleId, min(due) AS due FROM reminder_slot WHERE due IS NOT NULL GROUP BY ruleId) m
             ON s.ruleId=m.ruleId AND s.due=m.due
           GROUP BY s.ruleId, s.due`,
        )
        .toArray()
        .map((r) => [r.ruleId, r]),
    );
    const snoozeNext = new Map(
      this.sql
        .exec<{ ruleId: string; snooze: number }>(
          "SELECT ruleId, min(snooze) AS snooze FROM reminder_notice WHERE snooze IS NOT NULL GROUP BY ruleId",
        )
        .toArray()
        .map((r) => [r.ruleId, r.snooze]),
    );
    const managedSet = new Set(
      this.sql.exec<{ ruleId: string }>("SELECT ruleId FROM reminder_managed").toArray().map((r) => r.ruleId),
    );
    return {
      settings,
      pushPublicKey: pushPublicKey(this.env),
      rules: rows.map((row) => {
        const rule = JSON.parse(row.document) as ReminderInput;
        const slot = slotNext.get(row.id);
        const snooze = snoozeNext.get(row.id);
        const nextAt =
          slot && snooze !== undefined
            ? Math.min(slot.due, snooze)
            : slot
              ? slot.due
              : snooze ?? null;
        return {
          ...rule,
          id: row.id,
          ...(managedSet.has(row.id) && { managed: true }),
          ...deliveryState(rule, settings, nextAt, slot && slot.due === nextAt ? slot.anchor : null),
        };
      }),
    };
  }

  configure(settings: ReminderSettings, now = Date.now()) {
    const before = this.settings();
    this.storage.kv.put(settingsKey, settings);
    if (JSON.stringify(settings) === JSON.stringify(before)) return settings;
    // A different civil zone defines different routine occurrences. Queued and
    // in-flight runs bound to the previous schedule lose their authority.
    if (settings.timeZone !== before.timeZone) this.sql.exec("DELETE FROM reminder_routine_run WHERE id IN (SELECT id FROM routine_run_context WHERE eventKind='schedule.fired')");
    for (const row of this.sql.exec<RuleRow>("SELECT * FROM reminder_rule").toArray()) {
      const rule = JSON.parse(row.document) as ReminderInput;
      if (rule.trigger.kind === "due-tasks") {
        if (rule.enabled) this.sql.exec("UPDATE reminder_rule SET scanAfter='' WHERE id=?", row.id);
      } else if (
        (rule.trigger.kind === "daily" || rule.trigger.kind === "routine") &&
        before.timeZone === settings.timeZone
      ) {
        // Published days must stay published; preserve the next scheduled day.
        this.sql.exec(
          "UPDATE reminder_slot SET due=anchor WHERE ruleId=? AND due IS NOT NULL",
          row.id,
        );
      } else
        this.reconcile(row, rule, rule.taskId ? this.db.task(rule.taskId) : undefined, now, true);
    }
    if (before.eventLead !== settings.eventLead || before.deadlineLead !== settings.deadlineLead || before.taskLead !== settings.taskLead)
      for (const task of this.db.tasks()) this.taskChanged(task, now);
    return settings;
  }

  set(id: string, rule: ReminderInput, now = Date.now(), owner?: string, managed = false) {
    // Only a verified planner owner can bind a routine. Chat-created routines go through human review.
    const eventKind = routineEventKind(rule.trigger);
    if (eventKind && !owner)
      throw new PlannerError(
        409,
        "Set up scheduled agent instructions from your signed-in reminder settings.",
      );
    if (rule.taskId && !this.db.task(rule.taskId)) throw new PlannerError(404, "Task not found.");
    const doc = JSON.stringify(rule);
    const old = this.row(id);
    if (old?.document === doc) return this.rule(id)!;
    if (old) {
      const oldRule = JSON.parse(old.document) as ReminderInput;
      if (
        oldRule.taskId === rule.taskId &&
        oldRule.enabled === rule.enabled &&
        JSON.stringify(oldRule.trigger) === JSON.stringify(rule.trigger)
      ) {
        this.sql.exec("UPDATE reminder_rule SET document=? WHERE id=?", doc, id);
        this.sql.exec(
          "UPDATE reminder_notice SET title=? WHERE ruleId=? AND action IS NULL",
          rule.title,
          id,
        );
        return this.rule(id)!;
      }
    }
    if (
      !managed && !old &&
      this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM reminder_rule WHERE id NOT IN (SELECT ruleId FROM reminder_managed)").one().n >= 250
    )
      throw new PlannerError(409, "A planner can have up to 250 reminder rules.");
    this.remove(id);
    const generation = crypto.randomUUID();
    const scanAfter = rule.enabled && rule.trigger.kind === "due-tasks" ? "" : null;
    this.sql.exec(
      "INSERT INTO reminder_rule(id,taskId,kind,document,generation,scanAfter) VALUES(?,?,?,?,?,?)",
      id,
      rule.taskId ?? null,
      rule.trigger.kind,
      doc,
      generation,
      scanAfter,
    );
    if (eventKind && eventKind !== "schedule.fired" && rule.enabled)
      this.runs.subscribe(id, eventKind, now);
    if (eventKind)
      this.sql.exec("INSERT INTO reminder_routine_owner(ruleId,owner) VALUES(?,?)", id, owner!);
    if (rule.trigger.kind !== "due-tasks")
      this.reconcile(
        { id, generation, document: doc, scanAfter },
        rule,
        rule.taskId ? this.db.task(rule.taskId) : undefined,
        now,
      );
    return this.rule(id)!;
  }

  remove(id: string) {
    this.sql.exec("DELETE FROM reminder_rule WHERE id=?", id);
    return { id };
  }

  taskChanged(task: Task, now = Date.now()) {
    const settings = this.settings();
    const inherited = task.status !== "planned"
      ? null
      : task.due && !task.deadlineEventId && settings.deadlineLead != null
        ? { anchor: "due" as const, minutes: settings.deadlineLead }
        : settings[task.kind === "event" ? "eventLead" : "taskLead"] != null && (task.schedule || task.workSessions?.length)
          ? { anchor:"start" as const, minutes:settings[task.kind === "event" ? "eventLead" : "taskLead"]! } : null;
    let alert = task.reminder === undefined ? inherited : task.reminder;
    if (alert && task.reminder === undefined) {
      const probe: ReminderInput = {
        title: task.title,
        taskId: task.id,
        enabled: true,
        trigger: alert.anchor === "at" ? { kind: "at", at: alert.at } : { kind: "before", ...alert },
      };
      const anchor = taskAnchor(probe, task, settings);
      const expiry = anchor === null ? null : anchor + (lead(probe) ? 0 : grace);
      if (expiry === null || expiry < now) alert = null;
    }
    const managed = this.sql.exec<{ruleId:string}>("SELECT ruleId FROM reminder_managed WHERE taskId=?",task.id).toArray()[0];
    if (alert) {
      // A stable derived UUID also keeps approval previews identical to their eventual writes.
      const ruleId = managed?.ruleId ?? task.id.slice(0,14) + "8" + task.id.slice(15);
      if (!managed && this.row(ruleId)) throw new PlannerError(409,"Reminder ID already in use.");
      this.set(ruleId,{title:task.title,taskId:task.id,enabled:true,trigger:alert.anchor==="at"?{kind:"at",at:alert.at}:{kind:"before",...alert}},now,undefined,true);
      this.sql.exec("INSERT OR REPLACE INTO reminder_managed(taskId,ruleId) VALUES(?,?)",task.id,ruleId);
    } else if (managed) this.remove(managed.ruleId);
    const rows = this.sql.exec<RuleRow>(
      "SELECT * FROM reminder_rule WHERE taskId=? OR kind='due-tasks'",
      task.id,
    );
    for (const row of rows.toArray())
      this.reconcile(row, JSON.parse(row.document) as ReminderInput, task, now);
  }

  private reconcile(
    row: RuleRow,
    rule: ReminderInput,
    task: Task | undefined,
    now: number,
    reschedule = false,
  ) {
    const slot = task?.id ?? "";
    const settings = this.settings();
    const anchor = !rule.enabled
      ? null
      : rule.trigger.kind === "daily" || rule.trigger.kind === "routine"
        ? nextDaily(rule.trigger.time, settings.timeZone, now)
        : taskAnchor(rule, task, settings);
    if (anchor === null) {
      this.sql.exec("DELETE FROM reminder_slot WHERE ruleId=? AND slot=?", row.id, slot);
      if (task)
        this.sql.exec("DELETE FROM reminder_notice WHERE ruleId=? AND taskId=?", row.id, task.id);
      return;
    }
    const delivered =
      this.sql
        .exec(
          "SELECT 1 FROM reminder_occurrence WHERE ruleId=? AND slot=? AND anchor=? AND source=''",
          row.id,
          slot,
          anchor,
        )
        .toArray().length > 0;
    const due = delivered ? null : anchor - lead(rule);
    this.sql.exec(
      `INSERT INTO reminder_slot(ruleId,slot,taskId,anchor,due) VALUES(?,?,?,?,?)
			ON CONFLICT(ruleId,slot) DO UPDATE SET anchor=excluded.anchor,due=excluded.due
			WHERE reminder_slot.anchor<>excluded.anchor OR (? AND reminder_slot.due IS NOT NULL)`,
      row.id,
      slot,
      task?.id ?? null,
      anchor,
      due,
      reschedule ? 1 : 0,
    );
    if (task)
      this.sql.exec(
        "DELETE FROM reminder_notice WHERE ruleId=? AND taskId=? AND anchor<>?",
        row.id,
        task.id,
        anchor,
      );
  }

  nextDue(): number | null {
    if (this.settings().paused) return null;
    const row = this.sql
      .exec<Record<string, number | null>>(`SELECT
      (SELECT min(due) FROM reminder_slot) AS slot,
      (SELECT min(snooze) FROM reminder_notice) AS snooze,
      (SELECT min(due) FROM reminder_routine_run) AS routine,
      (SELECT min(due) FROM reminder_brief) AS brief,
      (SELECT min(due) FROM reminder_push) AS push,
      (SELECT min(due) FROM workspace_push) AS workspacePush,
      (SELECT 1 FROM reminder_rule WHERE scanAfter IS NOT NULL LIMIT 1) AS backfill`)
      .one();
    const pending = Object.values(row).filter((at): at is number => at !== null);
    // A past alarm wakes immediately, but workerd rejects zero or negative epoch times.
    return pending.length ? Math.max(1, Math.min(...pending)) : null;
  }

  private backfill(now: number) {
    const row = this.sql
      .exec<RuleRow>("SELECT * FROM reminder_rule WHERE scanAfter IS NOT NULL ORDER BY id LIMIT 1")
      .toArray()[0];
    if (!row) return;
    const tasks = this.sql
      .exec<{ document: string }>(
        "SELECT document FROM task WHERE id>? ORDER BY id LIMIT ?",
        row.scanAfter,
        batch,
      )
      .toArray();
    let cursor: string | null = null;
    const rule = JSON.parse(row.document) as ReminderInput;
    for (const value of tasks) {
      const task = JSON.parse(value.document) as Task;
      this.reconcile(row, rule, task, now, true);
      cursor = task.id;
    }
    this.sql.exec(
      "UPDATE reminder_rule SET scanAfter=? WHERE id=?",
      tasks.length < batch ? null : cursor,
      row.id,
    );
  }

  private summary(kind: "agenda" | "blocked", day: string, zone: string) {
    const end = civilTime(Temporal.PlainDate.from(day).add({ days: 1 }), "00:00", zone);
    const start = civilTime(day, "00:00", zone);
    const upcoming = `(json_extract(t.document,'$.currentDay')=? OR json_extract(t.document,'$.due.date')=?
			OR unixepoch(json_extract(t.document,'$.due.at')) >= ? AND unixepoch(json_extract(t.document,'$.due.at')) < ?
			OR unixepoch(json_extract(t.document,'$.schedule.start')) >= ? AND unixepoch(json_extract(t.document,'$.schedule.start')) < ?)`;
    const blocked = `EXISTS(SELECT 1 FROM dependency d JOIN task p ON p.id=d.prerequisite
			WHERE d.dependent=t.id AND json_extract(p.document,'$.completed')=0 AND NOT (json_extract(p.document,'$.kind')='event' AND (
        (json_extract(p.document,'$.schedule.type')='fixed' AND unixepoch(json_extract(p.document,'$.schedule.end'))<=unixepoch())
        OR (json_extract(p.document,'$.schedule.type')='day' AND coalesce(json_extract(p.document,'$.schedule.endDateExclusive'),date(json_extract(p.document,'$.schedule.date'),'+1 day'))<=?)
      )))`;
    const args = [day, day, day, start / 1000, end / 1000, start / 1000, end / 1000, ...(kind === "blocked" ? [day] : [])];
    return this.sql
      .exec<BriefTask>(
        `SELECT t.id, json_extract(t.document,'$.title') title, coalesce(json_extract(t.document,'$.due.at'),json_extract(t.document,'$.due.date')) due, json_extract(t.document,'$.schedule.start') start, ${blocked} blocked FROM task t
			WHERE json_extract(t.document,'$.status')='planned' AND ${upcoming} ${kind === "blocked" ? "AND " + blocked : ""}
			ORDER BY coalesce(unixepoch(json_extract(t.document,'$.due.at')),unixepoch(json_extract(t.document,'$.due.date'),'+1 day'),unixepoch(json_extract(t.document,'$.schedule.start')),9223372036854775807), t.id LIMIT 6`,
        ...args,
      )
      .toArray();
  }

  private renderBrief(kind: "agenda" | "blocked", tasks: BriefTask[], order: number[] = []) {
    const sorted = [...new Set([...order, ...tasks.map((_, i) => i)])].map((i) => tasks[i]);
    return (
      (kind === "blocked" ? "Waiting on prerequisites today: " : "In your planner today: ") +
      sorted
        .slice(0, 5)
        .map((t) => t.title)
        .join(", ") +
      (tasks.length > 5 ? ", and more." : ".")
    );
  }

  finishBrief(jobId: string, order: number[], now = Date.now()) {
    const job = this.sql
      .exec<BriefJob>("SELECT * FROM reminder_brief WHERE id=?", jobId)
      .toArray()[0];
    if (!job) return false;
    const ruleRow = this.row(job.ruleId)!;
    const rule = JSON.parse(ruleRow.document) as ReminderInput;
    const settings = this.settings();
    if (settings.paused) return false;
    const quietEnd = afterQuiet(now, settings);
    if (quietEnd > now) {
      this.sql.exec("UPDATE reminder_brief SET due=? WHERE id=?", quietEnd, jobId);
      return false;
    }
    this.sql.exec("DELETE FROM reminder_brief WHERE id=?", job.id);
    if (!rule.enabled || rule.trigger.kind !== "daily" || now > job.anchor + grace) return false;
    const date = zoned(job.anchor, settings.timeZone).toPlainDate().toString();
    const tasks = this.summary(rule.trigger.summary, date, settings.timeZone);
    if (!tasks.length) return false;
    const sameSnapshot = JSON.stringify(tasks) === job.snapshot;
    const validOrder =
      order.length <= 5 &&
      new Set(order).size === order.length &&
      order.every((i) => Number.isInteger(i) && i >= 0 && i < tasks.length);
    const body = this.renderBrief(
      rule.trigger.summary,
      tasks,
      sameSnapshot && validOrder ? order : [],
    );
    this.emit(
      ruleRow.id,
      ruleRow.generation,
      null,
      job.anchor,
      job.anchor + grace,
      rule.title,
      body,
      now,
    );
    return true;
  }

  private async deliverBriefs(commit: CommitTaskWrite, now: number) {
    const jobs = await commit(() => {
      if (this.settings().paused) return [];
      const jobs = this.sql
        .exec<BriefJob>("SELECT * FROM reminder_brief WHERE due<=? ORDER BY due LIMIT 4", now)
        .toArray();
      const dispatch: BriefJob[] = [];
      for (const job of jobs) {
        if (now >= job.deadline) this.finishBrief(job.id, [], now);
        else {
          this.sql.exec("UPDATE reminder_brief SET due=? WHERE id=?", job.deadline, job.id);
          dispatch.push(job);
        }
      }
      return dispatch;
    });
    await Promise.all(
      jobs.map(async (job) => {
        // Dispatch waits only for durable admission. The model runs in its own object and
        // the shared planner alarm can deliver other reminders during model execution.
        try {
          await this.synthesize(this.scope, job.id, job.snapshot);
        } catch {
          await commit(() => this.finishBrief(job.id, [], now));
        }
      }),
    );
  }

  private emit(
    ruleId: string,
    generation: string,
    taskId: string | null,
    anchor: number,
    expires: number,
    title: string,
    body: string,
    now: number,
    source = "",
  ) {
    // One durable receipt per source occurrence. Returning a task to an earlier
    // schedule or reopening it may recreate its slot, but cannot repeat delivery.
    const inserted =
      this.sql
        .exec(
          "INSERT INTO reminder_occurrence(ruleId,slot,anchor,source,expires) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING 1",
          ruleId,
          taskId ?? "",
          anchor,
          source,
          expires,
        )
        .toArray().length > 0;
    if (!inserted) return;
    const id = crypto.randomUUID();
    this.publish({ id, title, body, reminderId: ruleId, ...(taskId && { taskId }) });
    this.sql.exec(
      "INSERT INTO reminder_notice(id,ruleId,taskId,generation,anchor,expires,created,title,body) VALUES(?,?,?,?,?,?,?,?,?)",
      id,
      ruleId,
      taskId,
      generation,
      anchor,
      expires,
      now,
      title,
      body,
    );
    if (pushPublicKey(this.env))
      this.sql.exec(
        "INSERT INTO reminder_push(noticeId,deviceId,due) SELECT ?,id,? FROM reminder_device",
        id,
        now,
      );
  }

  private dueSlot(slot: Slot, settings: ReminderSettings, now: number) {
    const row = this.row(slot.ruleId)!;
    const rule = JSON.parse(row.document) as ReminderInput;
    const trigger = rule.trigger;
    const task = slot.taskId ? this.db.task(slot.taskId) : undefined;
    if (
      !rule.enabled ||
      (trigger.kind !== "daily" &&
        trigger.kind !== "routine" &&
        taskAnchor(rule, task, settings) !== slot.anchor)
    ) {
      this.reconcile(row, rule, task, now);
      return;
    }
    const quietEnd = afterQuiet(now, settings);
    if (quietEnd > now) {
      this.sql.exec(
        "UPDATE reminder_slot SET due=? WHERE ruleId=? AND slot=?",
        quietEnd,
        row.id,
        slot.slot,
      );
      return;
    }
    const expires = lead(rule) ? slot.anchor : slot.anchor + grace;
    if (now <= expires) {
      const display = zoned(slot.anchor, settings.timeZone).toPlainTime().toString().slice(0, 5);
      if (trigger.kind === "routine") {
        const claimed =
          this.sql
            .exec(
              "INSERT OR IGNORE INTO reminder_occurrence(ruleId,slot,anchor,source,expires) VALUES(?,?,?,?,?) RETURNING 1",
              row.id,
              "",
              slot.anchor,
              "routine",
              expires,
            )
            .toArray().length > 0;
        if (claimed) {
          const day = zoned(slot.anchor, settings.timeZone).toPlainDate().toString();
          this.runs.enqueue({id:crypto.randomUUID(),ruleId:row.id,anchor:slot.anchor,
            expires:nextDaily(trigger.time, settings.timeZone, now),due:now,day,zone:settings.timeZone});
        }
      } else if (trigger.kind === "daily") {
        const date = zoned(slot.anchor, settings.timeZone).toPlainDate().toString();
        const tasks = this.summary(trigger.summary, date, settings.timeZone);
        if (tasks.length && trigger.synthesize) {
          this.sql.exec(
            "INSERT INTO reminder_brief(id,ruleId,snapshot,anchor,due,deadline) VALUES(?,?,?,?,?,?)",
            crypto.randomUUID(),
            row.id,
            JSON.stringify(tasks),
            slot.anchor,
            now,
            now + 30_000,
          );
        } else if (tasks.length) {
          this.emit(
            row.id,
            row.generation,
            null,
            slot.anchor,
            expires,
            rule.title,
            this.renderBrief(trigger.summary, tasks),
            now,
          );
        }
      } else {
        const body =
          trigger.kind === "at"
            ? (task?.title ?? rule.title)
            : task!.title +
              (trigger.kind === "before" && trigger.anchor === "start"
                ? " starts at "
                : " is due at ") +
              display +
              ".";
        this.emit(row.id, row.generation, slot.taskId, slot.anchor, expires, rule.title, body, now);
      }
    }
    if (trigger.kind === "daily" || trigger.kind === "routine")
      this.reconcile(row, rule, undefined, now);
    else
      this.sql.exec(
        "UPDATE reminder_slot SET due=NULL WHERE ruleId=? AND slot=?",
        row.id,
        slot.slot,
      );
  }

  act(ruleId: string, occurrence: string, minutes?: number, now = Date.now()) {
    const notice = this.sql
      .exec<Notice>("SELECT * FROM reminder_notice WHERE id=? AND ruleId=?", occurrence, ruleId)
      .toArray()[0];
    if (!notice) throw new PlannerError(404, "Reminder occurrence not found.");
    const action = minutes === undefined ? "dismiss" : "snooze:" + minutes;
    if (notice.action === action) return { id: occurrence };
    if (notice.action !== null) throw new PlannerError(409, "This occurrence was already handled.");
    if (notice.expires < now) throw new PlannerError(409, "This reminder has expired.");
    this.sql.exec(
      "UPDATE reminder_notice SET action=?,snooze=? WHERE id=?",
      action,
      minutes === undefined ? null : now + minutes * minute,
      occurrence,
    );
    this.sql.exec("DELETE FROM reminder_push WHERE noticeId=?", occurrence);
    return { id: occurrence };
  }

  private dueSnooze(notice: Notice, settings: ReminderSettings, now: number) {
    const due = afterQuiet(now, settings);
    if (due > now) {
      this.sql.exec("UPDATE reminder_notice SET snooze=? WHERE id=?", due, notice.id);
      return;
    }
    this.sql.exec("UPDATE reminder_notice SET snooze=NULL WHERE id=?", notice.id);
    if (now > notice.snooze! + grace || (notice.taskId && this.db.task(notice.taskId)?.status !== "planned"))
      return;
    this.emit(
      notice.ruleId,
      notice.generation,
      notice.taskId,
      notice.anchor,
      now + grace,
      notice.title,
      notice.body,
      now,
      notice.id,
    );
  }

  subscribe(id: string, subscription: ReminderSubscription) {
    if (!pushPublicKey(this.env)) throw new PlannerError(409, "Web Push is not configured.");
    const doc = JSON.stringify(subscription);
    this.storage.transactionSync(() => {
      const existing = this.sql.exec<{ id: string; document: string }>(
        "SELECT id,document FROM reminder_device WHERE id=? OR endpoint=?", id, subscription.endpoint,
      ).toArray();
      if (existing.some(device => device.id === id && device.document === doc)) return;
      if (!existing.length && this.sql.exec<{ n: number }>("SELECT count(*) n FROM reminder_device").one().n >= 16)
        throw new PlannerError(409, "This planner already has 16 subscribed devices.");

      const alias = existing.find(device => device.id !== id);
      // An endpoint can be re-registered under a new local ID. Release its unique
      // index entry, then move outstanding deliveries before the old row cascades.
      if (alias) this.sql.exec("UPDATE reminder_device SET endpoint='' WHERE id=?", alias.id);
      this.sql.exec(
        `INSERT INTO reminder_device(id,endpoint,document) VALUES(?,?,?)
         ON CONFLICT(id) DO UPDATE SET endpoint=excluded.endpoint,document=excluded.document`,
        id, subscription.endpoint, doc,
      );
      if (alias) {
        for (const table of ["reminder_push", "workspace_push"]) {
          this.sql.exec(
            `INSERT OR IGNORE INTO ${table}(noticeId,deviceId,due,attempt)
             SELECT noticeId,?,due,attempt FROM ${table} WHERE deviceId=?`,
            id, alias.id,
          );
        }
        this.sql.exec("DELETE FROM reminder_device WHERE id=?", alias.id);
      }
    });
    return { id };
  }
  async testDevice(id:string){
    const device=this.sql.exec<{document:string}>("SELECT document FROM reminder_device WHERE id=?",id).toArray()[0];
    if(!device)throw new PlannerError(404,"Enable notifications on this device first.");
    if(!pushPublicKey(this.env))throw new PlannerError(409,"Push delivery is not configured.");
    const status=await sendReminderPush(this.env,JSON.parse(device.document),{id:crypto.randomUUID(),title:"Twodo test notification",body:"Reminders are enabled on this device.",test:true},Date.now()+60000,this.scope);
    if(status<200||status>=300)throw new PlannerError(409,"The push provider did not accept this test. Re-enable device notifications and try again.");
    return {accepted:true};
  }
  unsubscribe(id: string) {
    this.sql.exec("DELETE FROM reminder_device WHERE id=?", id);
    return { id };
  }

  queueWorkspacePush(id:string,now:number) {
    if(pushPublicKey(this.env)) this.sql.exec("INSERT OR IGNORE INTO workspace_push(noticeId,deviceId,due) SELECT ?,id,? FROM reminder_device",id,now);
  }

  private claimPush(now: number): DeviceJob | undefined {
    const job = this.sql
      .exec<DeviceJob>(
        `SELECT p.*,d.document FROM (SELECT *,0 AS workspace FROM reminder_push UNION ALL SELECT *,1 FROM workspace_push) p
			JOIN reminder_device d ON p.deviceId=d.id WHERE p.due<=? ORDER BY p.due LIMIT 1`,
        now,
      )
      .toArray()[0];
    if (job)
      this.sql.exec(
        `UPDATE ${job.workspace?'workspace_push':'reminder_push'} SET due=?,attempt=attempt+1 WHERE noticeId=? AND deviceId=?`,
        now + minute,
        job.noticeId,
        job.deviceId,
      );
    return job;
  }

  authorizesRoutine(conversation?: string, submission?: string, now = Date.now()) {
    if (!conversation?.startsWith("routine:") || this.settings().paused) return false;
    const run = conversation.split(":", 2)[1];
    const row = this.sql
      .exec<{ owner: string; expires: number }>(
        "SELECT o.owner,u.expires FROM routine_run_context u JOIN reminder_routine_owner o USING(ruleId) WHERE u.id=? AND u.attempts>0 AND u.eventKind='schedule.fired'",
        run,
      )
      .toArray()[0];
    if (!row || conversation !== `routine:${run}:${row.owner}`) return false;

    const [runId, type, itemId, version] = (submission ?? "").split("/");
    if (runId !== run) return false;
    if (type === "planner_routine") return row.expires > now;
    if (!itemId || !["inbox_result", "inbox_revision"].includes(type)) return false;
    // An outstanding question can be answered after the next day's run.
    // Only the server's decision signal can resume its original conversation.
    return (
      this.sql
        .exec(
          "SELECT 1 FROM agent_inbox WHERE id=? AND version=? AND status<>'pending' AND json_extract(document,'$.conversation')=?",
          itemId,
          Number(version),
          conversation,
        )
        .toArray().length > 0
    );
  }

  async processDue(commit: CommitTaskWrite, now = Date.now()) {
    const firstDue = this.nextDue();
    if (firstDue === null || firstDue > now) return;
    await commit(() => {
      const settings = this.settings();
      if (settings.paused) return;
      this.sql.exec(
        "DELETE FROM reminder_occurrence WHERE rowid IN (SELECT rowid FROM reminder_occurrence WHERE expires < ? LIMIT ?)",
        now - grace,
        batch,
      );
      this.sql.exec(
        "DELETE FROM reminder_notice WHERE id IN (SELECT id FROM reminder_notice WHERE snooze IS NULL AND expires < ? LIMIT ?)",
        now - 30 * 86_400_000,
        batch,
      );
      this.runs.prune(now, batch);
      this.backfill(now);
      for (const slot of this.sql
        .exec<Slot>("SELECT * FROM reminder_slot WHERE due<=? ORDER BY due LIMIT ?", now, batch)
        .toArray())
        this.dueSlot(slot, settings, now);
      for (const notice of this.sql
        .exec<Notice>(
          "SELECT * FROM reminder_notice WHERE snooze<=? ORDER BY snooze LIMIT ?",
          now,
          batch,
        )
        .toArray())
        this.dueSnooze(notice, settings, now);
    });
    await this.deliverBriefs(commit, now);
    await this.runs.deliverDue(commit, now, () => this.settings().paused, this.admitRoutine);
    for (let i = 0; i < 4; i++) {
      const deferred = await commit(() => {
        const settings = this.settings();
        if (settings.paused) return "stop" as const;
        const quietEnd = afterQuiet(now, settings);
        if (quietEnd > now) {
          this.sql.exec("UPDATE reminder_push SET due=? WHERE due<=?", quietEnd, now);
          this.sql.exec("UPDATE workspace_push SET due=? WHERE due<=?", quietEnd, now);
          return "stop" as const;
        }
        return this.claimPush(now);
      });
      if (!deferred || deferred === "stop") return;
      const job = deferred;
      const table=job.workspace?'workspace_push':'reminder_push';
      const notice = job.workspace ? this.sql.exec<{id:string;title:string;body:string;action:null;expires:number}>("SELECT id,'Twodo' AS title,'You have an update in Main.' AS body,NULL AS action,? AS expires FROM agent_inbox WHERE id=? AND status IN ('pending','published')",now+3600000,job.noticeId).toArray()[0] : this.sql
        .exec<Notice>("SELECT * FROM reminder_notice WHERE id=?", job.noticeId)
        .toArray()[0];
      let status = 204;
      const sub = JSON.parse(job.document) as ReminderSubscription;
      if (sub.expirationTime && sub.expirationTime <= now) status = 410;
      else if (notice && !notice.action && notice.expires >= now) {
        try {
          status = await sendReminderPush(this.env, sub, notice, notice.expires, this.scope);
        } catch {
          status = 503;
        }
      }
      await commit(() => {
        const keys = [job.noticeId, job.deviceId, job.attempt + 1];
        if (status >= 400 && this.sql.exec(
          "SELECT 1 FROM reminder_device WHERE id=? AND document<>?", job.deviceId, job.document,
        ).toArray().length) {
          // The provider rejected the previous subscription while keys were rotating.
          this.sql.exec(`UPDATE ${table} SET due=?,attempt=0 WHERE noticeId=? AND deviceId=? AND attempt=?`, Date.now(), ...keys);
          return;
        }
        if (status === 404 || status === 410)
          this.sql.exec(
            "DELETE FROM reminder_device WHERE id=? AND document=?",
            job.deviceId,
            job.document,
          );
        else if ((status === 429 || status >= 500) && job.attempt < 5)
          this.sql.exec(
            `UPDATE ${table} SET due=? WHERE noticeId=? AND deviceId=? AND attempt=?`,
            now + Math.pow(2, job.attempt) * minute,
            ...keys,
          );
        else
          this.sql.exec(
            `DELETE FROM ${table} WHERE noticeId=? AND deviceId=? AND attempt=?`,
            ...keys,
          );
      });
    }
  }
}
