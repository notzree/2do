import { env, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import { recentHabitMinutes } from "../src/db/priority-history.ts";
import { taskDetails } from "../src/interfaces/task-plugins.ts";
import { plan } from "../src/interfaces/plan.ts";

const day = "2032-04-20";
const date = (offset: number) =>
  new Date(Date.parse(day) + offset * 86_400_000).toISOString().slice(0, 10);
const rule = { frequency: "daily", interval: 1, timeZone: "UTC" };

function fixture(test: (sql: SqlStorage) => void) {
  const stub = env.USER_PLANNER.getByName(crypto.randomUUID());
  return runInDurableObject(stub, (_, ctx) => {
    const sql = ctx.storage.sql;
    sql.exec("INSERT INTO task_plugin_install VALUES ('fitness','test'),('productivity','test')");
    test(sql);
  });
}

function occurrence(sql: SqlStorage, seriesId: string | null, offset: number, extra: object = {}) {
  const id = crypto.randomUUID(),
    currentDay = date(offset);
  const doc = JSON.stringify({
    id,
    kind: "task",
    title: "Training",
    status: "completed",
    currentDay,
    durationMinutes: 1,
    schedule: { type: "day", date: currentDay },
    ...(seriesId ? { seriesId, occurrenceDay: currentDay } : { recurrence: rule }),
    ...extra,
  });
  sql.exec("INSERT INTO task(id, document) VALUES(?, ?)", id, doc);
  if (!seriesId) sql.exec("INSERT INTO planner_series VALUES(?,?,?,1,NULL)", id, doc, currentDay);
  return id;
}

function log(sql: SqlStorage, id: string, offset: number, minutes: number | null, fitness = false) {
  const [type, source, metric] = fitness
    ? ["fitness.activity", "activity", "fitness.minutes"]
    : ["productivity.work-session", "work", "productivity.minutes"];
  sql.exec(
    `INSERT OR REPLACE INTO plugin_metric_observation
    (taskId,typeId,sourceKey,metricId,metricVersion,day,value,revision) VALUES(?,?,?,?,1,?,?,?)`,
    id,
    type,
    source,
    metric,
    date(offset),
    minutes,
    crypto.randomUUID(),
  );
}

function wearable(
  sql: SqlStorage,
  id: string,
  offset: number,
  minutes: number,
  source: string,
  state = "matched",
) {
  const workout = crypto.randomUUID(),
    d = date(offset);
  sql.exec(
    `INSERT INTO connected_workout
    (id,account,scan,day,activity,start,minutes,elapsedMinutes,running)
    VALUES(?,'watch','scan',?,'run',?,?,100,1)`,
    workout,
    d,
    d + "T12:00:00Z",
    minutes,
  );
  sql.exec(
    `INSERT INTO connected_workout_metric(workoutId,metricId,metricVersion,day,value)
    VALUES(?,'fitness.minutes',1,?,?),(?,'fitness.run-minutes',1,?,100)`,
    workout,
    d,
    minutes,
    workout,
    d,
  );
  sql.exec(
    "INSERT INTO workout_task_link(workoutId,taskId,state,metricSource) VALUES(?,?,?,?)",
    workout,
    id,
    state,
    source,
  );
}

function measure(sql: SqlStorage, ids: string[]) {
  const cursors: { rowsRead: number; rowsWritten: number }[] = [];
  const observed = {
    exec(statement: string, ...args: SqlStorageValue[]) {
      const cursor = sql.exec(statement, ...args);
      cursors.push(cursor);
      return cursor;
    },
  } as SqlStorage;
  const estimates = recentHabitMinutes(observed, ids, day);
  expect(cursors).toHaveLength(ids.length ? 1 : 0);
  expect(cursors.every((cursor) => cursor.rowsWritten === 0)).toBe(true);
  return { estimates, reads: cursors[0]?.rowsRead ?? 0 };
}

it("uses real confirmed session logs, corrections and removals without modifying the task duration", async () => {
  const stub = env.USER_PLANNER.getByName(crypto.randomUUID());
  const id = crypto.randomUUID();
  async function request(path: string, method = "GET", body?: object) {
    const response = await stub.fetch("https://test/api/" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    expect(response.ok, path + " " + JSON.stringify(result)).toBe(true);
    return result;
  }
  await request("task-plugins/productivity", "PUT", { enabled: true });
  await request("planning/habits/" + id, "PUT", {
    title: "Practice",
    start: date(-3),
    recurrence: { ...rule, until: day },
    durationMinutes: 10,
  });
  await request("planning/calendar-range?from=" + date(-3) + "&to=" + date(1), "POST");
  const tasks = plan
    .parse(await request("tasks"))
    .tasks.sort((a, b) => a.currentDay!.localeCompare(b.currentDay!));
  const read = () =>
    runInDurableObject(stub, (_, ctx) => recentHabitMinutes(ctx.storage.sql, [id], day).get(id));
  const path = (index: number) =>
    "tasks/" + tasks[index].id + "/subtypes/productivity.work-session";
  async function record(index: number, minutes?: number) {
    const details = taskDetails.parse(await request("tasks/" + tasks[index].id + "/details"));
    const { installationEpoch, taskRevision, subtypeRevision, workflowRevision } =
      details.workflows![0];
    await request(path(index) + "/actions/" + (minutes === undefined ? "clear" : "log"), "POST", {
      commandId: crypto.randomUUID(),
      installationEpoch,
      taskRevision,
      subtypeRevision,
      workflowRevision,
      input: minutes === undefined ? {} : { day: tasks[index].currentDay, minutes },
    });
  }
  expect(tasks).toHaveLength(4);
  for (const index of [0, 1, 2]) {
    await request(path(index), "PUT", { revision: null, data: {} });
    await record(index, [40, 50, 150][index]);
  }
  const before = await request("tasks");
  expect(await read()).toEqual({ minutes: 50, samples: 3 });
  expect(await request("tasks")).toEqual(before);
  await record(1, 55.5);
  expect(await read()).toEqual({ minutes: 56, samples: 3 });
  await request("task-plugins/productivity", "PUT", { enabled: false });
  expect(await read()).toBeUndefined();
  await request("task-plugins/productivity", "PUT", { enabled: true });
  expect(await read()).toEqual({ minutes: 56, samples: 3 });
  await record(0);
  expect(await read()).toBeUndefined();
  expect(plan.parse(await request("tasks")).tasks.every((t) => t.durationMinutes === 10)).toBe(
    true,
  );
});

it("requires three distinct measured occurrences and applies both civil-day boundaries", () =>
  fixture((sql) => {
    const series = occurrence(sql, null, -56);
    log(sql, series, -56, 20);
    log(sql, series, -56, 21, true);
    const second = occurrence(sql, series, -30);
    log(sql, second, -29, 42);
    // Multiple types on one task count once. Skips, unconfirmed, stale or future records never count.
    log(sql, occurrence(sql, series, -20, { status: "cancelled" }), -20, 90);
    log(sql, occurrence(sql, series, -19), -19, null);
    log(sql, occurrence(sql, series, -18), -18, 0);
    log(sql, occurrence(sql, series, -17), -17, -1);
    log(sql, occurrence(sql, series, -16), -57, 45);
    log(sql, occurrence(sql, series, -57), -1, 60);
    log(sql, occurrence(sql, series, -15), 0, 60);
    log(sql, occurrence(sql, series, 0), -1, 60);
    log(sql, occurrence(sql, series, 1), 1, 60);
    occurrence(sql, series, -13, {
      workSessions: [
        { type: "fixed", start: date(-13) + "T12:00Z", end: date(-13) + "T13:00Z", pinned: true },
      ],
    });
    const stale = occurrence(sql, series, -12);
    log(sql, stale, -12, 45);
    sql.exec("UPDATE plugin_metric_observation SET metricVersion=2 WHERE taskId=?", stale);
    wearable(sql, occurrence(sql, series, -11), -11, 120, "wearable", "review");
    const peer = occurrence(sql, null, -5);
    log(sql, peer, -5, 60);
    expect(measure(sql, []).reads).toBe(0);
    expect(measure(sql, [series, series, peer]).estimates.size).toBe(0);
    log(sql, occurrence(sql, series, -1), -1, 29.5);
    expect(measure(sql, [series, series, peer]).estimates).toEqual(
      new Map([[series, { minutes: 30, samples: 3 }]]),
    );
  }));

it("matches Overview source precedence, manual corrections and wearable fallback after a clear", () =>
  fixture((sql) => {
    const series = occurrence(sql, null, -3),
      b = occurrence(sql, series, -2),
      c = occurrence(sql, series, -1);
    log(sql, series, -3, 30, true);
    wearable(sql, series, -3, 90, "manual");
    log(sql, b, -2, 95, true);
    wearable(sql, b, -2, 40, "wearable");
    log(sql, c, -1, 50, true);
    log(sql, series, -3, 10);
    log(sql, b, -2, 15);
    log(sql, c, -1, 20);
    const read = () => recentHabitMinutes(sql, [series], day).get(series);
    expect(read()).toEqual({ minutes: 40, samples: 3 });
    // An out-of-period correction is not a clear and must not resurrect watch data.
    log(sql, series, -57, 25, true);
    expect(read()).toEqual({ minutes: 40, samples: 3 });
    sql.exec(
      "DELETE FROM plugin_metric_observation WHERE taskId=? AND typeId='fitness.activity'",
      series,
    );
    expect(read()).toEqual({ minutes: 50, samples: 3 });
    sql.exec("DELETE FROM task_plugin_install WHERE id='fitness'");
    expect(read()).toEqual({ minutes: 15, samples: 3 });
    sql.exec("DELETE FROM task_plugin_install");
    expect(read()).toBeUndefined();
  }));

it("limits each series independently to the twelve most recent logs and rejects unrelated records", () =>
  fixture((sql) => {
    const focus = occurrence(sql, null, -30),
      workout = occurrence(sql, null, -30);
    const event = occurrence(sql, null, -30, { kind: "event" });
    const after = occurrence(sql, null, -30, { recurrence: { ...rule, afterCompletion: true } });
    for (let n = 1; n <= 13; n++) {
      log(sql, occurrence(sql, focus, -n), -n, n <= 6 ? 9 : 20);
      log(sql, occurrence(sql, workout, -n), -n, 45, true);
      log(sql, occurrence(sql, event, -n), -n, 100);
      log(sql, occurrence(sql, after, -n), -n, 100);
    }
    expect(measure(sql, [focus, workout, event, after]).estimates).toEqual(
      new Map([
        [focus, { minutes: 15, samples: 12 }],
        [workout, { minutes: 45, samples: 12 }],
      ]),
    );
    // Recency follows the log date, not the planned date.
    sql.exec(
      `UPDATE plugin_metric_observation SET day=? WHERE taskId=(
    SELECT id FROM task WHERE json_extract(document,'$.seriesId')=? AND json_extract(document,'$.occurrenceDay')=?)`,
      date(-20),
      focus,
      date(-1),
    );
    expect(measure(sql, [focus]).estimates.get(focus)).toEqual({ minutes: 20, samples: 12 });
  }));

it("bounds dense input before the joins and never infers from a truncated series", () =>
  fixture((sql) => {
    const ids = Array.from({ length: 33 }, () => {
      const id = occurrence(sql, null, -6);
      for (let n = 1; n <= 3; n++) log(sql, occurrence(sql, id, -n), -n, 30);
      return id;
    });
    const capped = measure(sql, [ids[0], ...ids]);
    expect(capped.estimates.size).toBe(32);
    expect(capped.estimates.has(ids[31])).toBe(true);
    expect(capped.estimates.has(ids[32])).toBe(false);
    sql.exec(
      `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<2000)
    INSERT INTO task(id,document)
    SELECT printf('copies-%05d',n),json_object('kind','task','status','completed',
      'seriesId',?,'occurrenceDay',?) FROM seq`,
      ids[0],
      date(-1),
    );
    const dense = measure(sql, [ids[0]]);
    expect(dense.estimates.size).toBe(0);
    expect(dense.reads).toBeLessThan(350);
  }));

it("keeps rows read bounded with 10,000 unrelated or older occurrences and current metric rows", () =>
  fixture((sql) => {
    const series = occurrence(sql, null, -10);
    const empty = occurrence(sql, null, -30);
    for (let n = 1; n <= 3; n++) log(sql, occurrence(sql, series, -n), -n, 40);
    const lookup = () => measure(sql, [series, empty]);
    const baseline = lookup();
    sql.exec(
      `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<10000)
    INSERT INTO task(id,document)
    SELECT printf('old-%05d', n),json_object('kind','task','status','completed',
      'seriesId',CASE WHEN n%2=0 THEN ? ELSE 'unrelated' END,
      'occurrenceDay',CASE WHEN n%2=0 THEN date('1990-01-01', '+'||n||' days') ELSE ? END)
      FROM seq`,
      series,
      date(-1),
    );
    sql.exec(
      `INSERT INTO plugin_metric_observation(taskId,typeId,sourceKey,metricId,metricVersion,day,value,revision)
    SELECT id,'productivity.work-session','work','productivity.minutes',1,?,999,id
    FROM task WHERE id LIKE 'old-%'`,
      date(-1),
    );
    sql.exec(
      `INSERT INTO connected_workout(id,account,scan,day,activity,start,minutes,elapsedMinutes,running)
    SELECT id,'watch','scan',?,'run',?,90,100,1 FROM task WHERE id LIKE 'old-%'`,
      date(-1),
      date(-1) + "T09:00:00Z",
    );
    sql.exec(`INSERT INTO connected_workout_metric(workoutId,metricId,metricVersion,day,value)
    SELECT id,'fitness.minutes',1,day,minutes FROM connected_workout`);
    sql.exec(`INSERT INTO workout_task_link(workoutId,taskId,state,metricSource)
    SELECT id,id,'matched','wearable' FROM connected_workout`);
    const large = lookup();
    expect(large.estimates).toEqual(baseline.estimates);
    expect(large.estimates.get(series)).toEqual({ minutes: 40, samples: 3 });
    console.log("Priority history rows read", {
      baseline: baseline.reads,
      withHistory: large.reads,
    });
    expect(large.reads).toBeLessThanOrEqual(baseline.reads + 8);
  }));
