import { createHash } from "node:crypto";
import { digestUuid } from "./agent-keys.ts";
import { Temporal } from "@js-temporal/polyfill";
import { createTask, type Task } from "../interfaces/plan.ts";
import { HabitDatabase } from "../db/habits.ts";
import { shiftSchedule, scheduleDay } from "./task-days.ts";
import { Planner, PlannerError } from "./planner.ts";

type Rule = NonNullable<Task["recurrence"]>;
type Series = {
  id: string;
  template: string;
  firstDay: string;
  cursor: number;
  wake: number | null;
};
const unit = { daily: "days", weekly: "weeks", monthly: "months", yearly: "years" } as const;
export function repeatDay(day: string, rule: Rule, count: number) {
  const seed = Temporal.PlainDate.from(day);
  if (rule.frequency === "weekly" && rule.weekdays?.length && count > 0) {
    const weekdays = [...new Set(rule.weekdays)].sort((a, b) => a - b);
    const rest = weekdays.filter((n) => n > seed.dayOfWeek);
    if (count <= rest.length)
      return seed.add({ days: rest[count - 1] - seed.dayOfWeek }).toString();
    const i = count - rest.length - 1,
      week = Math.floor(i / weekdays.length) + 1;
    return seed
      .add({ days: week * 7 * rule.interval + weekdays[i % weekdays.length] - seed.dayOfWeek })
      .toString();
  }
  return seed.add({ [unit[rule.frequency]]: rule.interval * count }).toString();
}
function firstRepeatAtOrAfter(first: string, rule: Rule, from: string) {
  const distance = Temporal.PlainDate.from(first).until(from).days;
  let lo = 1, hi = 1;
  while (
    hi < Math.max(1, distance + 1) &&
    Temporal.PlainDate.compare(repeatDay(first, rule, hi), from) < 0
  ) hi *= 2;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (Temporal.PlainDate.compare(repeatDay(first, rule, mid), from) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function anchor(task: Task, zone: string) {
  return (
    scheduleDay(task.schedule, zone) ??
    (task.due?.type === "day"
      ? task.due.date
      : task.due &&
        Temporal.Instant.from(task.due.at).toZonedDateTimeISO(zone).toPlainDate().toString())
  );
}
function occurrenceFields(base: Task, day: string, first: string, zone: string) {
  const days = Temporal.PlainDate.from(first).until(day).days;
  const shift = (value: string) => Temporal.PlainDate.from(value).add({ days }).toString();
  const due =
    base.due?.type === "day"
      ? { ...base.due, date: shift(base.due.date) }
      : base.due
        ? {
            ...base.due,
            at: Temporal.Instant.from(base.due.at)
              .toZonedDateTimeISO(base.due.timeZone)
              .add({ days })
              .toInstant()
              .toString(),
          }
        : null;
  return {
    title: base.title,
    kind: base.kind,
    durationMinutes: base.durationMinutes,
    reminder:
      base.reminder?.anchor === "at"
        ? {
            ...base.reminder,
            at: Temporal.Instant.from(base.reminder.at)
              .toZonedDateTimeISO(zone)
              .add({ days })
              .toInstant()
              .toString(),
          }
        : base.reminder,
    meeting: base.meeting,
    schedule: base.schedule
      ? shiftSchedule(base.schedule, shift(scheduleDay(base.schedule, zone)!), zone)
      : null,
    due,
  };
}

// A persisted cursor makes deleting/skipping an occurrence permanent. Extend each
// series in bounded alarm transactions so long-running series survive restarts.
export class Recurrences {
  private editing = false;
  readonly habits: HabitDatabase;
  constructor(
    private sql: SqlStorage,
    private planner: Planner,
    private inherit: (source: Task, target: Task) => void,
  ) {
    this.habits = new HabitDatabase(sql);
  }
  migrate() {
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS planner_series(id TEXT PRIMARY KEY,template TEXT NOT NULL,firstDay TEXT NOT NULL,cursor INTEGER NOT NULL,wake INTEGER); CREATE INDEX IF NOT EXISTS series_wake ON planner_series(wake); CREATE TABLE IF NOT EXISTS series_skip(seriesId TEXT,day TEXT,PRIMARY KEY(seriesId,day)); CREATE INDEX IF NOT EXISTS series_items ON task(json_extract(document,'$.seriesId'),json_extract(document,'$.occurrenceDay'))",
    );
    this.habits.migrate();
  }
  nextDue() {
    return this.sql.exec<{ wake: number | null }>("SELECT min(wake) wake FROM planner_series").one()
      .wake;
  }
  changed(task: Task, previous?: Task) {
    if (this.editing) return;
    if (task.seriesId || (!task.recurrence && !previous?.recurrence)) {
      if (task.seriesId && task.completed && !previous?.completed) this.afterCompletion(task);
      return;
    }
    if (task.recurrence && !previous?.recurrence) {
      const first = anchor(task, task.recurrence.timeZone);
      if (!first) throw new PlannerError(409, "Choose a first date for this series.");
      this.sql.exec(
        "INSERT INTO planner_series VALUES(?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET template=excluded.template,firstDay=excluded.firstDay,cursor=1,wake=excluded.wake",
        task.id,
        JSON.stringify(task),
        first,
        task.recurrence.afterCompletion ? null : Date.now(),
      );
    } else if (
      previous?.recurrence &&
      JSON.stringify(previous.recurrence) !== JSON.stringify(task.recurrence)
    ) {
      throw new PlannerError(409, "Use the repeat series controls to change future occurrences.");
    }
    if (task.completed && !previous?.completed) this.afterCompletion(task);
  }
  private afterCompletion(task: Task) {
    const row = this.series(task.seriesId ?? task.id);
    if (!row || !task.completedAt) return;
    const base = JSON.parse(row.template) as Task;
    const rule = base.recurrence!;
    if (!rule.afterCompletion || base.id !== task.id) return;
    const finished = Temporal.Instant.from(task.completedAt)
      .toZonedDateTimeISO(rule.timeZone)
      .toPlainDate()
      .toString();
    const day = repeatDay(finished, rule, 1);
    if (rule.until && day > rule.until) return;
    const source = anchor(task, rule.timeZone) ?? row.firstDay;
    const next = this.create(base, day, source, row.id, task);
    this.sql.exec(
      "UPDATE planner_series SET firstDay=?,template=? WHERE id=?",
      day,
      JSON.stringify({ ...next, recurrence: rule }),
      row.id,
    );
  }
  private series(id: string) {
    return this.sql.exec<Series>("SELECT * FROM planner_series WHERE id=?", id).toArray()[0];
  }
  private occurrenceId(seed: string, day: string) {
    for (let attempt = 0; ; attempt++) {
      const input = attempt === 0 ? `${seed}/${day}` : `${seed}/${day}#${attempt}`;
      const id = digestUuid(createHash("sha256").update(input).digest("hex"));
      if (!this.sql.exec("SELECT 1 FROM task WHERE id=?", id).toArray().length) return id;
    }
  }
  private create(template: Task, day: string, first: string, seriesId: string, source = template) {
    const rule = template.recurrence!;
    const id = this.occurrenceId(rule.afterCompletion ? source.id : seriesId, day);
    const instance = this.planner.create(
      createTask.parse({
        id,
        description: template.description,
        study: source.study,
        tags: source.tags,
        timeZone: rule.timeZone,
        ...occurrenceFields(source, day, first, rule.timeZone),
        parentId: this.planner.get(seriesId).parentId,
      }),
      undefined,
      undefined,
      { classify: false, occurrence: { seriesId, occurrenceDay: day } },
    );
    this.inherit(source, instance);
    return instance;
  }
  // One indexed lookup per visible series, including permanent skips. A busy
  // week should not cost a database read per already-materialized occurrence.
  private knownDays(id: string, from: string, to: string) {
    const rows = this.sql.exec<{ day: string }>(`
      SELECT json_extract(document,'$.occurrenceDay') AS day FROM task
      WHERE json_extract(document,'$.seriesId')=? AND json_extract(document,'$.occurrenceDay')>=?
        AND json_extract(document,'$.occurrenceDay')<?
      UNION ALL SELECT day FROM series_skip WHERE seriesId=? AND day>=? AND day<?`,
      id, from, to, id, from, to,
    );
    return new Set(Array.from(rows, row => row.day));
  }
  ensureRange(from: string, to: string) {
    const series = this.sql
      .exec<Series>(
        "SELECT * FROM planner_series WHERE firstDay < ? AND coalesce(json_extract(template,'$.recurrence.until'),?) >= ? AND coalesce(json_extract(template,'$.recurrence.afterCompletion'),0)=0",
        to,
        to,
        from,
      )
      .toArray();
    for (const row of series) {
      const base = JSON.parse(row.template) as Task,
        rule = base.recurrence!;
      const initial = firstRepeatAtOrAfter(row.firstDay, rule, from);
      let known: Set<string> | undefined;
      for (let count = initial; ; count++) {
        const day = repeatDay(row.firstDay, rule, count);
        if (
          Temporal.PlainDate.compare(day, to) >= 0 ||
          (rule.until && Temporal.PlainDate.compare(day, rule.until) > 0)
        )
          break;
        known ??= this.knownDays(row.id, from, to);
        if (!known.has(day)) this.create(base, day, row.firstDay, row.id);
      }
    }
  }
  extend(now = Date.now()) {
    const row = this.sql
      .exec<Series>("SELECT * FROM planner_series WHERE wake<=? ORDER BY wake,id LIMIT 1", now)
      .toArray()[0];
    if (!row) return;
    const base = JSON.parse(row.template) as Task,
      rule = base.recurrence!;
    const today = Temporal.Instant.fromEpochMilliseconds(now)
      .toZonedDateTimeISO(rule.timeZone)
      .toPlainDate();
    const horizon = today.add({ days: 45 }).toString();
    let count = row.cursor,
      wake: number | null = now;
    // A backdated habit must not flood the alarm queue with years of old
    // unchecked work. Calendar reads can still materialize any older range.
    if (base.kind === "task" && base.schedule) {
      const from = today.subtract({ days: 27 }).toString();
      if (repeatDay(row.firstDay, rule, count) < from)
        count = firstRepeatAtOrAfter(row.firstDay, rule, from);
    }
    let known: Set<string> | undefined;
    for (let i = 0; i < 32; i++) {
      const day = repeatDay(row.firstDay, rule, count);
      if (rule.until && day > rule.until) {
        wake = null;
        break;
      }
      if (day > horizon) {
        wake = Temporal.PlainDate.from(day)
          .subtract({ days: 45 })
          .toZonedDateTime(rule.timeZone).epochMilliseconds;
        break;
      }
      known ??= this.knownDays(row.id, day, today.add({ days: 46 }).toString());
      if (!known.has(day)) this.create(base, day, row.firstDay, row.id);
      count++;
    }
    this.sql.exec("UPDATE planner_series SET cursor=?,wake=? WHERE id=?", count, wake, row.id);
  }
  private endHabit(row: Series, template: Task, rule: Rule) {
    const today = Temporal.Now.plainDateISO(rule.timeZone).toString();
    const last = rule.until && rule.until < today ? rule.until : today;
    const recurrence = { ...rule, until: last < row.firstDay ? row.firstDay : last };
    this.editing = true;
    try {
      // Preserve the original series and all historical links. Future exceptions
      // become standalone tasks, only untouched generated copies disappear.
      const root = this.planner.get(row.id);
      for (const { task, keep } of this.habits.future(row.id, last)) {
        const expected = occurrenceFields(template, task.occurrenceDay!, row.firstDay, rule.timeZone);
        const edited = keep || task.workSessions?.length || task.deadlineEventId ||
          task.parentId !== root.parentId || task.study !== template.study ||
          (task.description ?? "") !== (template.description ?? "") ||
          JSON.stringify(task.tags ?? []) !== JSON.stringify(template.tags ?? []) ||
          Object.entries(expected).some(([field, value]) =>
            JSON.stringify(task[field as keyof Task] ?? null) !== JSON.stringify(value ?? null));
        if (edited)
          this.planner.setSeriesMetadata(task.id, { seriesId: undefined, occurrenceDay: undefined });
        else this.planner.remove(task.id, task.revision);
      }
      if (row.firstDay > last && root.status === "planned")
        this.planner.update(root.id, { revision: root.revision, status: "cancelled" });
      this.planner.setSeriesMetadata(root.id, { recurrence });
      this.sql.exec(
        "UPDATE planner_series SET wake=NULL,template=? WHERE id=?",
        JSON.stringify({ ...template, recurrence }), row.id,
      );
      this.habits.stop(row.id, last);
    } finally {
      this.editing = false;
    }
  }
  edit(
    id: string,
    revision: number,
    scope: "following" | "all",
    change: {
      title?: string;
      stop?: boolean;
      recurrence?: Rule;
      schedule?: NonNullable<Task["schedule"]>;
    },
  ) {
    const item = this.planner.get(id);
    if (this.planner.revision() !== revision)
      throw new PlannerError(409, "Series changed. Refresh before editing.");
    const key = item.seriesId ?? item.id,
      row = this.series(key);
    if (!row) throw new PlannerError(409, "This series has ended.");
    const template = JSON.parse(row.template) as Task;
    const oldRule = template.recurrence!,
      rule = change.recurrence ?? oldRule;
    if ((scope === "all" || item.id === key) && change.stop && template.kind === "task" && template.schedule && !oldRule.afterCompletion) {
      this.endHabit(row, template, oldRule);
      return;
    }
    const all = this.sql.exec<{document: string}>(
      "SELECT document FROM task WHERE id=? UNION ALL SELECT document FROM task WHERE json_extract(document,'$.seriesId')=?",
      key, key,
    ).toArray().map(({ document }) => JSON.parse(document) as Task);
    const split = scope === "following" && item.id !== key;
    const root = split ? item : this.planner.get(key);
    const pivot = root.occurrenceDay ?? anchor(root, oldRule.timeZone) ?? row.firstDay;
    const start = change.schedule
      ? scheduleDay(change.schedule, rule.timeZone)!
      : (anchor(root, rule.timeZone) ?? pivot);
    if (rule.afterCompletion && root.kind === "event")
      throw new PlannerError(409, "Events repeat on calendar dates.");
    if (rule.until && rule.until < start && !change.stop)
      throw new PlannerError(409, "The series ends before its first occurrence.");
    const seriesKey = root.id;
    const active = all.filter((t) => !split || (t.occurrenceDay ?? row.firstDay) >= pivot);
    this.editing = true;
    try {
      if (split) {
        const until = Temporal.PlainDate.from(pivot).subtract({ days: 1 }).toString();
        this.sql.exec(
          "UPDATE planner_series SET wake=NULL,template=? WHERE id=?",
          JSON.stringify({ ...template, recurrence: { ...oldRule, until } }),
          key,
        );
        this.planner.setSeriesMetadata(key, { recurrence: { ...oldRule, until } });
        this.sql.exec(
          "INSERT OR IGNORE INTO series_skip SELECT ?,day FROM series_skip WHERE seriesId=? AND day>=?",
          seriesKey,
          key,
          pivot,
        );
      }
      const seed = {
        ...root,
        description: template.description,
        title: change.title ?? root.title,
        recurrence: rule,
        schedule: change.schedule ?? root.schedule,
      };
      const shift = Temporal.PlainDate.from(pivot).until(start).days;
      for (const member of active) {
        const originalDay = member.occurrenceDay ?? pivot;
        const nextDay = Temporal.PlainDate.from(originalDay).add({ days: shift }).toString();
        const historical =
          member.status !== "planned" ||
          (member.kind === "event" &&
            member.schedule?.type === "fixed" &&
            Date.parse(member.schedule.end) < Date.now());
        if (member.id === seriesKey) {
          if (change.title || change.schedule)
            this.planner.update(member.id, {
              revision: this.planner.get(member.id).revision,
              ...(change.title && { title: change.title }),
              ...(change.schedule && { schedule: change.schedule }),
            });
          this.planner.setSeriesMetadata(member.id, {
            seriesId: undefined,
            occurrenceDay: start,
            recurrence: change.stop ? null : rule,
          });
          continue;
        }
        // Preserve completed logs, edited exceptions, and imported/published events.
        const isException =
          anchor(member, oldRule.timeZone) !== originalDay || member.title !== template.title;
        let repeats =
          !change.stop && !rule.afterCompletion && (!rule.until || nextDay <= rule.until);
        if (repeats && change.recurrence) {
          let lo = 1,
            hi = Math.max(1, Temporal.PlainDate.from(start).until(nextDay).days);
          while (lo < hi) {
            const mid = Math.floor((lo + hi) / 2);
            if (repeatDay(start, rule, mid) < nextDay) lo = mid + 1;
            else hi = mid;
          }
          repeats = repeatDay(start, rule, lo) === nextDay;
        }
        if (
          !repeats &&
          !historical &&
          !isException &&
          (member.description ?? "") === (template.description ?? "") &&
          !this.sql.exec("SELECT 1 FROM calendar_link WHERE taskId=?", member.id).toArray().length
        ) {
          this.planner.remove(member.id, member.revision);
          continue;
        }
        if (!historical && repeats && (change.title || change.schedule)) {
          this.planner.update(member.id, {
            revision: member.revision,
            ...(change.title && { title: change.title }),
            ...(change.schedule &&
              !isException && { schedule: shiftSchedule(change.schedule, nextDay, rule.timeZone) }),
          });
        }
        const keepInSeries = repeats && (!historical || shift === 0);
        this.planner.setSeriesMetadata(member.id, {
          seriesId: keepInSeries ? seriesKey : undefined,
          occurrenceDay: keepInSeries ? (historical ? originalDay : nextDay) : undefined,
          recurrence: undefined,
        });
      }
      if (change.stop) this.sql.exec("DELETE FROM planner_series WHERE id=?", seriesKey);
      else {
        const latest =
          rule.afterCompletion && !change.recurrence && !split
            ? { ...template, title: change.title ?? template.title }
            : seed;
        const cursor = change.recurrence || change.schedule || split ? 1 : row.cursor;
        if (change.recurrence || change.schedule) this.habits.resume(seriesKey);
        this.sql.exec(
          "INSERT OR REPLACE INTO planner_series VALUES(?,?,?,?,?)",
          seriesKey,
          JSON.stringify(latest),
          rule.afterCompletion && !change.recurrence && !split ? row.firstDay : start,
          cursor,
          rule.afterCompletion ? null : Date.now(),
        );
      }
    } finally {
      this.editing = false;
    }
  }
  removed(id: string) {
    if (this.editing) return;
    const task = this.sql
      .exec<{ document: string }>("SELECT document FROM task WHERE id=?", id)
      .toArray()[0];
    if (!task) return;
    const member = JSON.parse(task.document) as Task;
    if (member.seriesId && member.occurrenceDay)
      this.sql.exec(
        "INSERT OR IGNORE INTO series_skip VALUES(?,?)",
        member.seriesId,
        member.occurrenceDay,
      );
    const row = this.series(id);
    if (!row) return;
    // Deleting the first occurrence skips that date; promote the next visible
    // occurrence to own the remaining series so it can still be edited.
    let next = this.planner
      .plan()
      .tasks.filter((t) => t.seriesId === id && t.status === "planned")
      .sort((a, b) => (a.occurrenceDay ?? "").localeCompare(b.occurrenceDay ?? ""))[0];
    if (!next && member.recurrence) {
      const seed = JSON.parse(row.template) as Task,
        rule = member.recurrence;
      const from = rule.afterCompletion
        ? Temporal.Now.plainDateISO(rule.timeZone).toString()
        : row.firstDay;
      const day = repeatDay(from, rule, rule.afterCompletion ? 1 : row.cursor);
      if (!rule.until || day <= rule.until) next = this.create(seed, day, row.firstDay, id);
    }
    if (next && member.recurrence)
      this.edit(next.id, this.planner.revision(), "following", { recurrence: member.recurrence });
    this.sql.exec("DELETE FROM planner_series WHERE id=?", id);
  }
}
