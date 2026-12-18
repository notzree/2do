import type { UserPlanner } from "../src/user-planner.ts";
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import { Temporal } from "@js-temporal/polyfill";
import { planRequest } from "../src/interfaces/planning.ts";
import { type Task } from "../src/interfaces/plan.ts";
import { proposeSchedule } from "../src/core/schedule-allocation.ts";
import { repeatDay } from "../src/core/recurrences.ts";
import { extractTaskTime } from "../src/extractors/task-time.ts";
const zone = "America/Toronto";
const first = Temporal.Now.plainDateISO(zone).add({ days: 1 }).toString();
const week = (n: number) => Temporal.PlainDate.from(first).add({ weeks: n }).toString();
const rule = { frequency: "weekly" as const, interval: 1, timeZone: zone, until: week(3) };
function fixture() {
  const stub = (env.USER_PLANNER as DurableObjectNamespace<UserPlanner>).getByName(
    crypto.randomUUID(),
  );
  const call = async (path: string, method = "GET", body?: unknown) => {
    const res = await stub.fetch("https://test/api/" + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const value = res.status === 204 ? null : await res.json<any>();
    expect(res.ok, JSON.stringify(value)).toBe(true);
    return value;
  };
  const tick = async () => {
    await runInDurableObject(stub, async (obj) => {
      await obj.alarm!();
    });
  };
  return { call, stub, tick };
}
describe("personal planning", () => {
  it("classifies planning intents independently and preserves a single cutoff reminder", async () => {
    const mock = Object.assign(
      async (_s: string, fields: { path: string }[]): Promise<Record<string, number | string>> =>
        fields.some((f) => f.path === "scheduled_date")
          ? {
              scheduled_date: first,
              scheduled_date_phrase: "Tuesday",
              due_date: week(3),
              deadline_phrase: "until June",
            }
          : {
              repeat_phrase: "every Tuesday",
              repeat_days: 7,
              alert_phrase: "remind me",
              alert_minutes: 15,
              meeting_location: "Cedar",
            },
      {
        planningIntents: async () =>
          ["repeat", "alert", "meeting"] as ("repeat" | "alert" | "meeting")[],
      },
    );
    const details = await extractTaskTime(
      mock,
      "Meet in Cedar every Tuesday until June, remind me 15 minutes before",
      { timeZone: zone, defaultDate: first },
    );
    expect(details).toMatchObject({
      recurrence: { frequency: "weekly" },
      reminder: { minutes: 15 },
      meeting: { location: "Cedar" },
    });
    expect(details.due).toBeUndefined();
    const { call, stub } = fixture();
    const due = { type: "time", at: new Date(Date.now() + 3600000).toISOString(), timeZone: zone };
    const event = await call("tasks", "POST", { kind: "event", title: "Submission closes", due });
    await call("tasks", "POST", { title: "Submit work", deadlineEventId: event.id });
    await call("tasks", "POST", { title: "Submit evidence", deadlineEventId: event.id });
    await call("reminders/" + crypto.randomUUID(), "PUT", {
      title: "Due",
      trigger: { kind: "due-tasks", minutes: 15 },
      enabled: true,
    });
    await runInDurableObject(stub, async (obj, ctx) => {
      await obj.alarm!();
      expect(ctx.storage.sql.exec("SELECT taskId FROM reminder_slot").toArray()).toEqual([
        { taskId: event.id },
      ]);
    });
  });
  it("retains identity through split-series edits and never recreates a skipped date", async () => {
    const { call, tick } = fixture();
    const root = await call("tasks", "POST", {
      title: "Office hours",
      kind: "event",
      description: "Bring questions\nReview last week's work",
      schedule: { type: "day", date: first },
      recurrence: rule,
    });
    await tick();
    let plan = await call("tasks");
    const copies = (plan.tasks as Task[])
      .filter((t) => t.seriesId === root.id)
      .sort((a, b) => a.occurrenceDay!.localeCompare(b.occurrenceDay!));
    expect(copies.map((t) => t.occurrenceDay)).toEqual([week(1), week(2), week(3)]);
    expect(copies.every(t => t.description === root.description)).toBe(true);
    await call("tasks/" + copies[2].id, "PATCH", {
      revision: copies[2].revision, description: "Review the final draft",
    });
    await call("tasks/" + copies[1].id + "?expectedRevision=" + copies[1].revision, "DELETE");
    plan = await call("tasks");
    await call("planning/series/" + copies[0].id, "POST", {
      scope: "following",
      revision: plan.revision,
      title: "New office hours",
    });
    await tick();
    plan = await call("tasks");
    expect(plan.tasks.find((t: Task) => t.id === root.id).title).toBe("Office hours");
    expect(plan.tasks.find((t: Task) => t.id === copies[2].id)).toMatchObject({
      title: "New office hours",
      seriesId: copies[0].id,
      description: "Review the final draft",
    });
    expect(plan.tasks.some((t: Task) => t.occurrenceDay === week(2))).toBe(false);
    await call("planning/series/" + copies[0].id, "POST", {
      scope: "all", revision: plan.revision, stop: true,
    });
    expect(await call("tasks/" + copies[2].id)).toMatchObject({ description: "Review the final draft" });
  });
  it("completes a recurring child once and leaves the next occurrence planned", async () => {
    const { call } = fixture();
    const parent = await call("tasks", "POST", { title: "Maintenance" });
    const child = await call("tasks", "POST", {
      title: "Replace filter", parentId: parent.id,
      schedule: { type: "day", date: first },
      recurrence: { ...rule, afterCompletion: true },
    });
    const done = await call("tasks/" + parent.id, "PATCH", {
      revision: parent.revision, status: "completed",
    });
    const { tasks } = await call("tasks");
    expect(tasks).toHaveLength(3);
    expect(tasks.find((t: Task) => t.id === child.id)).toMatchObject({
      status: "completed", revision: done.revision, completedAt: done.completedAt,
    });
    expect(tasks.find((t: Task) => t.seriesId === child.id)).toMatchObject({
      status: "planned", parentId: parent.id, revision: done.revision + 1,
    });
  });
  it("makes exactly one successor after completion and handles end-of-month arithmetic", async () => {
    const { call } = fixture();
    const root = await call("tasks", "POST", {
      title: "Replace filter",
      schedule: { type: "day", date: first },
      recurrence: { ...rule, afterCompletion: true },
    });
    const done = await call("tasks/" + root.id, "PATCH", {
      revision: root.revision,
      completed: true,
    });
    const reopened = await call("tasks/" + root.id, "PATCH", {
      revision: done.revision,
      completed: false,
    });
    await call("tasks/" + root.id, "PATCH", { revision: reopened.revision, completed: true });
    expect((await call("tasks")).tasks).toHaveLength(2);
    expect(repeatDay("2028-01-31", { ...rule, frequency: "monthly" }, 2)).toBe("2028-03-31");
  });
  it("reports the real shortfall, keeps DAG order and rejects a stale allocation", async () => {
    const { call, stub } = fixture(),
      d = "2030-04-17",
      at = (h: string) => d + "T" + h + ":00Z";
    const draft = await call("tasks", "POST", {
      title: "Draft",
      durationMinutes: 60,
      schedule: { type: "day", date: d },
    });
    const review = await call("tasks", "POST", {
      title: "Review",
      durationMinutes: 30,
      due: { type: "time", at: at("12:00"), timeZone: "UTC" },
    });
    await call("dependencies/" + draft.id + "/" + review.id, "PUT");
    await call("tasks", "POST", {
      kind: "event",
      title: "Meeting",
      schedule: { type: "fixed", start: at("09:00"), end: at("10:50") },
    });
    const req = { date: d, timeZone: "UTC", taskIds: [review.id], startHour: 9, endHour: 12 };
    const proposal = await call("planning/proposals", "POST", req);
    expect(proposal.items.map((r: any) => [r.title, r.missingMinutes])).toEqual([
      ["Draft", 0],
      ["Review", 20],
    ]);
    await call("planning/apply", "POST", proposal);
    const stale = await stub.fetch("https://test/api/planning/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(proposal),
    });
    expect(stale.status).toBe(409);
    const accepted = await call("tasks");
    const again = proposeSchedule(accepted, planRequest.parse(req));
    expect(again.items).toEqual(proposal.items);
  });
  it("separates unassigned tasks, completed history, and unknown metric days", async () => {
    const { call } = fixture();
    const task = await call("tasks", "POST", {
      title: "Later",
      backlog: true,
      titleContext: { defaultDate: first, timeZone: zone },
    });
    await call("tasks", "POST", { title: "On day", schedule: { type: "day", date: first } });
    expect(
      (await call("tasks/search", "POST", { backlog: true })).tasks.map((t: Task) => t.id),
    ).toEqual([task.id]);
    await call("tasks/" + task.id, "PATCH", { revision: task.revision, completed: true });
    const from = Temporal.Now.plainDateISO("UTC").toString(),
      to = Temporal.PlainDate.from(from).add({ days: 1 }).toString();
    const stats = await call("planning/overview?from=" + from + "&to=" + to);
    expect(stats.cards.find((c: any) => c.id === "planner.completed")).toMatchObject({
      value: 1,
      sources: [{ taskId: task.id }],
    });
  });
  it("materializes a distant week on demand and preserves weekday recurrence after a reload", async () => {
    const { call } = fixture();
    const root = await call("tasks", "POST", {
      title: "Practice",
      schedule: { type: "day", date: "2030-01-07" },
      recurrence: { frequency: "weekly", interval: 1, weekdays: [1, 3], timeZone: zone },
    });
    const read = () => call("planning/calendar-range?from=2031-01-06&to=2031-01-13", "POST");
    const firstRead = await read();
    expect(await read()).toEqual(firstRead);
    const work = (await call("tasks")).tasks
      .filter((t: Task) => t.seriesId === root.id)
      .map((t: Task) => t.occurrenceDay)
      .sort();
    expect(work).toEqual(["2031-01-06", "2031-01-08"]);
  });
  it("assigns a selection atomically and preserves a fixed task's wall clock across DST", async () => {
    const { call, stub } = fixture();
    const task = await call("tasks", "POST", {
      title: "Timed work",
      schedule: { type: "fixed", start: "2027-03-12T14:00:00Z", end: "2027-03-12T15:00:00Z" },
    });
    const other = await call("tasks", "POST", { title: "Later", backlog: true });
    const body = {
      date: "2027-03-15",
      timeZone: zone,
      items: [
        { id: task.id, revision: task.revision },
        { id: other.id, revision: other.revision + 1 },
      ],
    };
    const res = await stub.fetch("https://test/api/planning/assign-day", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(409);
    expect((await call("tasks/" + task.id)).schedule).toEqual(task.schedule);
    body.items[1].revision = other.revision;
    await call("planning/assign-day", "POST", body);
    expect((await call("tasks/" + task.id)).schedule.start).toBe("2027-03-15T13:00:00Z");
    expect((await call("tasks/" + other.id)).currentDay).toBe(body.date);
  });
  it("replans only conflicting flexible work after a synced meeting and preserves accepted work until review", async () => {
    const { call, stub } = fixture(),
      d = "2030-04-17",
      at = (h: string) => d + "T" + h + ":00Z";
    const task = await call("tasks", "POST", {
      title: "Draft",
      durationMinutes: 30,
      schedule: { type: "day", date: d },
    });
    const proposal = await call("planning/proposals", "POST", {
      date: d,
      timeZone: "UTC",
      taskIds: [task.id],
    });
    await call("planning/apply", "POST", proposal);
    await stub.importCalendar("synthetic", "scan", [
      {
        id: "meeting",
        version: "1",
        personal: false,
        fields: {
          title: "Conference",
          schedule: { type: "fixed", start: at("09:00"), end: at("10:00") },
        },
        meeting: { location: "Cedar", joinUrl: "https://example.com/meet", busy: true },
      },
    ]);
    await stub.finishCalendarImport("synthetic", "scan");
    const pending = await call("planning/calendar-change");
    expect(pending.items[0].sessions[0].start).toBe("2030-04-17T10:00:00.000Z");
    expect((await call("tasks/" + task.id)).workSessions).toEqual(proposal.items[0].sessions);
  });
  it("extracts a clock alert independently of task placement and ignores text without reminder intent", async () => {
    const fields = Object.assign(
      async (_s: string, fs: { path: string }[]): Promise<Record<string, string | boolean>> =>
        fs.some((f) => f.path === "alert_phrase")
          ? {
              alert_phrase: "Remind me",
              alert_clock_phrase: "8 AM",
              alert_date: "2026-12-02",
              alert_date_phrase: "tomorrow",
              alert_is_work_time: false,
            }
          : {
              scheduled_date: "2026-12-02",
              scheduled_date_phrase: "tomorrow",
              due_time_phrase: "8 AM",
              due_time: "08:00:00",
            },
      { planningIntents: async () => ["alert"] as "alert"[] },
    );
    const result = await extractTaskTime(fields, "Return atlas. Remind me tomorrow at 8 AM.", {
      timeZone: zone,
      defaultDate: "2026-12-01",
    });
    expect(result.reminder).toEqual({ anchor: "at", at: "2026-12-02T13:00:00.000Z" });
    expect(result.schedule).toBeUndefined();
    expect(
      (await extractTaskTime(fields, "Return atlas.", { timeZone: zone })).reminder,
    ).toBeUndefined();
  });
  it("accepts the meeting and reminder tool arguments generated by live Copilot and rejects DST gaps", async () => {
    const { call, stub } = fixture();
    const body = {
      title: "Cedar review",
      kind: "event",
      timeZone: zone,
      schedule: { type: "fixed", start: "2030-12-08T11:00:00", end: "2030-12-08T11:30:00" },
      reminder: { anchor: "start", minutes: 15 },
    };
    const task = await call("tasks", "POST", body);
    expect(Date.parse(task.schedule.start)).toBe(Date.parse("2030-12-08T16:00:00Z"));
    expect(
      (await call("reminders")).rules.filter((r: { taskId: string }) => r.taskId === task.id),
    ).toHaveLength(1);
    const invalid = await stub.fetch("https://test/api/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...body,
        schedule: { type: "fixed", start: "2027-03-14T02:15:00", end: "2027-03-14T03:30:00" },
      }),
    });
    expect(invalid.status).toBe(400);
  });
  it("shifts a series backwards without ID collisions and detaches historical occurrences on shift", async () => {
    const { call, tick } = fixture();
    const start = Temporal.Now.plainDateISO(zone).add({ days: 5 }).toString();
    const dayAt = (offset: number) =>
      Temporal.PlainDate.from(start).add({ days: offset }).toString();
    const daily = { frequency: "daily" as const, interval: 1, timeZone: zone, until: dayAt(4) };
    const root = await call("tasks", "POST", {
      title: "Standup",
      schedule: { type: "day", date: start },
      recurrence: daily,
    });
    await tick();

    // Complete occurrence on dayAt(1), then shift the entire series +1 day.
    let plan = await call("tasks");
    const completedCopy = (plan.tasks as Task[]).find(
      (t) => t.seriesId === root.id && t.occurrenceDay === dayAt(1),
    )!;
    await call("tasks/" + completedCopy.id, "PATCH", {
      revision: completedCopy.revision,
      completed: true,
    });
    plan = await call("tasks");
    await call("planning/series/" + root.id, "POST", {
      scope: "all",
      revision: plan.revision,
      schedule: { type: "day", date: dayAt(1) },
      recurrence: { ...daily, until: dayAt(5) },
    });
    await tick();

    // Historical occurrence is detached (does not hijack dayAt(2)), and dayAt(2)..dayAt(5) exist.
    plan = await call("tasks");
    const detached = (plan.tasks as Task[]).find((t) => t.id === completedCopy.id)!;
    expect(detached.completed).toBe(true);
    expect(detached.seriesId).toBeUndefined();
    expect(detached.occurrenceDay).toBeUndefined();
    const shiftedDays = (plan.tasks as Task[])
      .filter((t) => t.seriesId === root.id)
      .map((t) => t.occurrenceDay)
      .sort();
    expect(shiftedDays).toEqual([dayAt(2), dayAt(3), dayAt(4), dayAt(5)]);

    // Now shift backwards by 1 day and extend past the original end date: must not collide on old IDs.
    await call("planning/series/" + root.id, "POST", {
      scope: "all",
      revision: plan.revision,
      schedule: { type: "day", date: start },
      recurrence: { ...daily, until: dayAt(6) },
    });
    await tick();
    plan = await call("tasks");
    const backDays = (plan.tasks as Task[])
      .filter((t) => t.seriesId === root.id)
      .map((t) => t.occurrenceDay)
      .sort();
    expect(backDays).toEqual([dayAt(1), dayAt(2), dayAt(3), dayAt(4), dayAt(5), dayAt(6)]);
  });

  it("computes local currentDay in assignTaskDay and reconciles overview deadline cutoffs on timezone change (M11)", async () => {
    const { call, stub } = fixture();
    // Task scheduled at 21:00 EST (02:00Z next UTC day) without capture timeZone.
    const lateTask = await call("tasks", "POST", {
      title: "Evening session",
      schedule: { type: "fixed", start: "2030-01-10T02:00:00Z", end: "2030-01-10T03:00:00Z" },
      due: { type: "day", date: "2030-01-15" },
    });
    await call("planning/assign-day", "POST", {
      date: "2030-01-11",
      timeZone: zone,
      items: [{ id: lateTask.id, revision: lateTask.revision }],
    });
    const reassigned = await call("tasks/" + lateTask.id);
    expect(reassigned.currentDay).toBe("2030-01-11");

    // Changing reporting timezone reconciles future planner_deadline_outcome cutoff rows.
    const beforeCutoffs = await runInDurableObject(stub, (_, { storage }) =>
      storage.sql
        .exec<{ cutoff: number }>("SELECT cutoff FROM planner_deadline_outcome WHERE taskId=?", lateTask.id)
        .toArray()
        .map((r) => r.cutoff),
    );
    await call("report-settings", "PUT", { timeZone: "Asia/Tokyo" });
    const afterCutoffs = await runInDurableObject(stub, (_, { storage }) =>
      storage.sql
        .exec<{ cutoff: number }>("SELECT cutoff FROM planner_deadline_outcome WHERE taskId=?", lateTask.id)
        .toArray()
        .map((r) => r.cutoff),
    );
    expect(afterCutoffs).toHaveLength(1);
    expect(afterCutoffs[0]).not.toBe(beforeCutoffs[0]);
  });
});
