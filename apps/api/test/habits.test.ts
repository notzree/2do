import { env, runInDurableObject } from "cloudflare:test";
import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vite-plus/test";
import { previewHabit } from "../src/core/habits.ts";
import type { TitleExtractor } from "../src/extractors/clairic.ts";
import { extractTaskTime } from "../src/extractors/task-time.ts";
import { firstHabitDay, habitReport } from "../src/interfaces/habits.ts";
import { plan, type Task } from "../src/interfaces/plan.ts";
import type { UserPlanner } from "../src/user-planner.ts";

const timeZone = "America/Toronto";
const day = (offset = 0) => Temporal.Now.plainDateISO(timeZone).add({ days: offset }).toString();
const daily = { frequency: "daily" as const, interval: 1, timeZone };
function planner() {
  const stub = (env.USER_PLANNER as DurableObjectNamespace<UserPlanner>).getByName(
    crypto.randomUUID(),
  );
  const request = (path: string, method = "GET", body?: unknown) =>
    stub.fetch("https://test/api/" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const call = async (path: string, method?: string, body?: unknown) => {
    const response = await request(path, method, body);
    const result = response.status === 204 ? null : await response.json();
    expect(response.ok, path + " " + JSON.stringify(result)).toBe(true);
    return result;
  };
  return {
    call,
    request,
    tick: () =>
      runInDurableObject(stub, async (instance) => {
        await instance.alarm();
      }),
    tasks: async () => plan.parse(await call("tasks")).tasks,
    read: async (date = day(), after?: string) =>
      habitReport.parse(
        await call("planning/habits?detail=daily&date=" + date + (after ? "&after=" + after : "")),
      ),
    range: (from: string, to: string) =>
      call("planning/calendar-range?from=" + from + "&to=" + to, "POST"),
    set: (task: Pick<Task, "id" | "revision">, status: Task["status"]) =>
      call("tasks/" + task.id, "PATCH", { revision: task.revision, status }),
  };
}

describe("scheduled task habits", () => {
  it("uses the selected weekday today in ordinary task capture and preserves an explicit later start", async () => {
    const cadence = "every Tuesday and Thursday";
    const input = "Gym " + cadence + " at 6 pm, remind me at 5 pm";
    const provider = (phrase: string, scheduled: string): TitleExtractor =>
      Object.assign(
        async (_: string, fields: { path: string }[]): ReturnType<TitleExtractor> =>
          fields.some((f) => f.path === "start_time")
            ? { scheduled_date_phrase: phrase, scheduled_date: scheduled, start_time: "18:00:00" }
            : {
                repeat_phrase: cadence,
                repeat_weekday_names: ["Tuesday", "Thursday"],
                repeat_days: 7,
                alert_phrase: "remind me",
                alert_clock_phrase: "5 pm",
                alert_time: "17:00:00",
              },
        { planningIntents: async () => ["repeat" as const, "alert" as const] },
      );
    const context = { referenceDate: "2026-12-17", timeZone };
    const sameDay = await extractTaskTime(provider("Tuesday", "2026-12-22"), input, context);
    expect(sameDay).toMatchObject({
      schedule: { start: "2026-12-17T23:00:00.000Z" },
      reminder: { at: "2026-12-17T22:00:00.000Z" },
    });
    const later = await extractTaskTime(
      provider("starting Dec 26", "2026-12-26"),
      input + " starting Dec 26",
      context,
    );
    expect(later).toMatchObject({
      schedule: { start: "2026-12-29T23:00:00.000Z" },
      reminder: { at: "2026-12-29T22:00:00.000Z" },
    });
  });

  it("requires source text for weekday groups and after-completion intervals", async () => {
    const input = "Read daily at 8 am";
    const result = await previewHabit({ text: input, date: day(), timeZone }, async () => ({
      repeat_phrase: "daily",
      repeat_days: 1,
      repeat_day_group: "weekdays",
      repeat_after_completion: "after completion",
      start_time: "08:00:00",
    }));
    expect(result.source).toBe("detected");
    expect(result.draft.recurrence).toEqual(daily);
  });

  it("reuses classification and grounded extraction, then aligns the first matching weekday", async () => {
    const provider: TitleExtractor = Object.assign(
      async (_: string, fields: { path: string }[]): ReturnType<TitleExtractor> =>
        fields.some((f) => f.path === "habit_title")
          ? { habit_title: "Gym", start_time: "18:00:00", duration_seconds: 2700 }
          : {
              repeat_phrase: "every Monday and Friday",
              repeat_weekday_names: ["Monday", "Friday"],
              repeat_days: 7,
              alert_phrase: "remind me",
              alert_minutes: 15,
              tags_explicit: ["training"],
            },
      { planningIntents: async () => ["alert" as const, "tags" as const] },
    );
    const result = await previewHabit(
      {
        text: "Gym every Monday and Friday at 6pm for 45 minutes, remind me 15 min before #training",
        date: "2027-03-10",
        timeZone,
      },
      provider,
    );
    expect(result).toMatchObject({
      source: "detected",
      draft: {
        title: "Gym",
        start: "2027-03-10",
        clock: "18:00",
        durationMinutes: 45,
        recurrence: { frequency: "weekly", weekdays: [1, 5], interval: 1, timeZone },
        reminder: { minutes: 15 },
        tags: ["training"],
      },
    });
    expect(firstHabitDay(result.draft.start, result.draft.recurrence)).toBe("2027-03-12");
    const { call, tasks, range } = planner();
    const path = "planning/habits/" + crypto.randomUUID();
    await call(path, "PUT", result.draft);
    await range("2027-03-10", "2027-03-18");
    const entries = (await tasks())
      .filter((t) => t.currentDay! < "2027-03-18")
      .sort((a, b) => a.currentDay!.localeCompare(b.currentDay!));
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      currentDay: "2027-03-12",
      schedule: { start: "2027-03-12T23:00:00Z", end: "2027-03-12T23:45:00Z" },
    });
    expect(entries[1]).toMatchObject({
      currentDay: "2027-03-15",
      schedule: { start: "2027-03-15T22:00:00Z", end: "2027-03-15T22:45:00Z" },
      tags: ["training"],
      reminder: { anchor: "start", minutes: 15 },
    });
  });

  it("keeps previews separate from writes and never invents an activity or an implicit commitment", async () => {
    const { call, tasks } = planner();
    const input = { text: "Leetcode", date: day(), timeZone };
    expect(await call("planning/habits/preview", "POST", input)).toMatchObject({
      draft: { title: input.text },
      source: "offline",
    });
    expect(await tasks()).toEqual([]);
    expect(
      await previewHabit(input, async () => ({
        habit_title: "Invented",
        repeat_phrase: "every week",
        repeat_days: 7,
      })),
    ).toMatchObject({ source: "choose", draft: { title: "Leetcode" } });
    expect(
      await previewHabit(input, async () => {
        throw new Error("Unavailable");
      }),
    ).toMatchObject({ source: "offline", draft: { title: "Leetcode" } });
  });

  it("rejects duplicate commands with changed fields, invalid weekdays, end dates and ambiguous clock times", async () => {
    const { call, request, tasks } = planner();
    const path = "planning/habits/" + crypto.randomUUID();
    const draft = { title: "Read", recurrence: daily, start: day() };
    const invalid = [
      { recurrence: { ...daily, afterCompletion: true } },
      { recurrence: { ...daily, weekdays: [2] } },
      { recurrence: { ...daily, frequency: "weekly", weekdays: [2, 2] } },
      { recurrence: { ...daily, until: day(-1) } },
      { start: "2027-03-14", clock: "02:30" },
      { start: "2027-11-07", reminder: { clock: "01:30" } },
    ];
    for (const extra of invalid)
      expect((await request(path, "PUT", { ...draft, ...extra })).status).toBe(400);
    const saved = await call(path, "PUT", draft);
    expect(await call(path, "PUT", draft)).toEqual(saved);
    expect((await request(path, "PUT", { ...draft, title: "Changed" })).status).toBe(409);
    const savedTasks = await tasks();
    expect(savedTasks.filter((t) => !t.seriesId)).toHaveLength(1);
    expect(new Set(savedTasks.map((t) => t.currentDay)).size).toBe(savedTasks.length);
  });

  it("distinguishes skips, missed work and an open day, and preserves history when ending", async () => {
    const { call, request, range, read, tasks, set } = planner();
    const id = crypto.randomUUID();
    await call("planning/habits/" + id, "PUT", {
      title: "Practice",
      recurrence: { ...daily, until: day(5) },
      start: day(-3),
      reminder: { clock: "08:30" },
    });
    await range(day(-3), day(5));
    const initial = (await read()).habits[0];
    expect(initial.occurrences.map((o) => o.day)).toEqual([day(-3), day(-2), day(-1), day()]);
    expect(initial.unlogged).toBe(3);
    await set(initial.occurrences[0], "completed");
    await set(initial.occurrences[1], "cancelled");
    expect(await call("days/" + day() + "/carryover?timeZone=" + timeZone, "POST")).toMatchObject({
      moved: 0,
    });
    const latest = await read();
    expect(latest.habits[0]).toMatchObject({
      completed: 1,
      skipped: 1,
      unlogged: 1,
      nextDay: day(1),
    });
    const summary = habitReport.parse(
      await call("planning/habits?seriesId=" + id + "&date=" + day()),
    );
    expect(summary.habits[0]).toMatchObject({
      completed: 1,
      skipped: 1,
      unlogged: 1,
      occurrences: [{ day: day() }],
    });
    await set(latest.habits[0].occurrences[1], "planned");
    expect((await read()).habits[0]).toMatchObject({ completed: 1, skipped: 0, unlogged: 2 });
    const modified = (await tasks()).find((t) => t.currentDay === day(2))!;
    await call("tasks/" + modified.id, "PATCH", {
      revision: modified.revision,
      description: "Bring notes",
    });
    const stop = { scope: "all", stop: true };
    expect(
      (await request("planning/series/" + id, "POST", { ...stop, revision: latest.revision }))
        .status,
    ).toBe(409);
    await call("planning/series/" + id, "POST", { ...stop, revision: (await read()).revision });
    await range(day(-3), day(6));
    const ended = (await read()).habits[0];
    expect(ended).toMatchObject({ completed: 1, unlogged: 2, stoppedOn: day(), nextDay: null });
    expect(ended.occurrences.map((o) => o.id)).toEqual(initial.occurrences.map((o) => o.id));
    const remaining = await tasks();
    expect(remaining).toHaveLength(5);
    expect(remaining.find((t) => t.id === modified.id)).toMatchObject({
      description: "Bring notes",
      status: "planned",
    });
    expect(remaining.find((t) => t.id === modified.id)?.seriesId).toBeUndefined();
  });

  it("limits alarm catch-up, treats explicit deletion as final and keeps ordinary repeats separate", async () => {
    const { call, read, range, tasks, tick } = planner();
    const id = crypto.randomUUID();
    const bounded = { ...daily, until: day(3) };
    await call("planning/habits/" + id, "PUT", {
      title: "Walk",
      recurrence: bounded,
      start: day(-1200),
    });
    await tick();
    const entries = await tasks();
    // One alarm can catch up the 28 history days and three remaining dates,
    // without materializing all the years since the original root.
    expect(entries).toHaveLength(32);
    expect(
      entries
        .filter((t) => t.seriesId)
        .every((t) => t.occurrenceDay! >= day(-27) && t.occurrenceDay! <= day(3)),
    ).toBe(true);
    const entry = (await read()).habits[0].occurrences.find((t) => t.day === day(-1))!;
    await call("tasks/" + entry.id + "?expectedRevision=" + entry.revision, "DELETE");
    await range(day(-27), day(1));
    await call("tasks", "POST", {
      kind: "event",
      title: "Lecture",
      schedule: { type: "day", date: day() },
      recurrence: { ...daily, until: day() },
    });
    await call("tasks", "POST", {
      title: "Replace filter",
      schedule: { type: "day", date: day() },
      recurrence: { ...daily, afterCompletion: true },
    });
    await call("tasks", "POST", {
      title: "Pay bill",
      due: { type: "day", date: day() },
      recurrence: { ...daily, until: day() },
    });
    const report = await read();
    expect(report.habits).toHaveLength(1);
    expect(report.habits[0].occurrences).toHaveLength(27);
    expect(report.habits[0].occurrences.some((t) => t.day === day(-1))).toBe(false);
    expect((await read()).revision).toBe(report.revision);
    expect((await planner().read()).habits).toEqual([]);
  });

  it("links tagged repeats as goal contributions and preserves confirmed evidence on stop", async () => {
    const { call, tasks, set, range, read } = planner();
    const goal = crypto.randomUUID(),
      id = crypto.randomUUID();
    await call("planner-goals", "POST", { id: goal, title: "Feel prepared for interviews" });
    await call("planning/habits/" + id, "PUT", {
      title: "LeetCode",
      recurrence: { ...daily, until: day(2) },
      start: day(),
      tags: ["School", "Interview prep"],
      supportsGoalId: goal,
    });
    await range(day(), day(3));
    const members = await tasks();
    expect(members).toHaveLength(3);
    expect(members.every((t) => t.tags?.join() === "School,Interview prep")).toBe(true);
    const data = async () =>
      (
        (await call("planner-goals")) as {
          achieved: boolean;
          links: { taskId: string; role: string; completed: boolean }[];
        }[]
      )[0];
    expect((await data()).links).toHaveLength(3);
    await set(
      members.find((t) => t.id === id)!,
      "completed",
    );
    await call("planning/series/" + id, "POST", {
      scope: "all",
      stop: true,
      revision: (await read()).revision,
    });
    expect(await data()).toMatchObject({
      achieved: false,
      links: [{ taskId: id, role: "contributes", completed: true }],
    });
  });

  it("pages large habit collections, isolates one series and safely ends a future habit", async () => {
    const { call, range, read, tasks } = planner();
    const start = day(90);
    const ids = Array.from({ length: 33 }, () => crypto.randomUUID()).sort();
    for (const id of ids)
      await call("planning/habits/" + id, "PUT", {
        title: "Practice",
        recurrence: { ...daily, until: day(91) },
        start,
      });
    const page = await read();
    expect(page.habits.map((h) => h.id)).toEqual(ids.slice(0, 32));
    expect(page.nextCursor).toBe(ids[31]);
    const next = await read(day(), page.nextCursor!);
    expect(next.habits.map((h) => h.id)).toEqual([ids[32]]);
    expect(next.nextCursor).toBeNull();
    const single = habitReport.parse(
      await call("planning/habits?seriesId=" + ids[32] + "&date=" + day()),
    );
    expect(single.habits).toEqual(next.habits);
    await call("planning/series/" + ids[0], "POST", {
      scope: "all",
      stop: true,
      revision: next.revision,
    });
    await range(start, day(92));
    const remaining = (await tasks()).filter((t) => t.id === ids[0] || t.seriesId === ids[0]);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({ status: "cancelled" });
    expect((await read()).habits[0]).toMatchObject({ stoppedOn: day(), nextDay: null });
  });
});
