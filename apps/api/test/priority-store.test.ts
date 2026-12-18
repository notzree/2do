import { env, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import { PriorityStore } from "../src/db/priorities.ts";
import { PlannerPriorities } from "../src/core/priorities.ts";

const day = "2026-12-18";
const now = Date.parse(day + "T15:00:00Z");
const zone = "America/Toronto";
const fields = {
  revision: 1,
  title: "Finish a chapter",
  status: "planned",
  completed: false,
  kind: "task",
  parentId: null,
  schedule: null,
  durationMinutes: 20,
  currentDay: day,
};
function fixture(run: (sql: SqlStorage) => void) {
  const stub = env.USER_PLANNER.getByName(crypto.randomUUID());
  return runInDurableObject(stub, (_, ctx) => run(ctx.storage.sql));
}

it("reads one measured goal shared by many tasks without scanning its history for each task", async () => {
  await fixture((sql) => {
    const goal = crypto.randomUUID(),
      title = "Finish database course";
    sql.exec(
      "INSERT INTO planner_goal VALUES(?,?,?,?)",
      goal,
      crypto.randomUUID(),
      "{}",
      JSON.stringify({
        title,
        manualAchievement: false,
        timeZone: zone,
        measurement: { comparison: "atLeast", target: 5, samples: 501, unit: "plans" },
      }),
    );
    sql.exec(
      `INSERT INTO task(id,document)
       WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<500)
       SELECT 'aaaaaaaa-0000-4000-8000-'||printf('%012d',n),json_set(?, '$.id','aaaaaaaa-0000-4000-8000-'||printf('%012d',n))
       FROM ids`,
      JSON.stringify(fields),
    );
    sql.exec("INSERT INTO goal_task_link SELECT ?,id,'contributes' FROM task", goal);
    sql.exec("INSERT INTO goal_result SELECT ?,id,?,5,NULL FROM task", goal, day);
    const cursors: { rowsRead: number; rowsWritten: number }[] = [];
    const observed = {
      exec(query: string, ...params: SqlStorageValue[]) {
        const cursor = sql.exec(query, ...params);
        cursors.push(cursor);
        return cursor;
      },
    } as SqlStorage;
    const ranker = new PlannerPriorities(new PriorityStore(observed));
    const snapshot = ranker.read(zone, now, true);
    expect(snapshot.ready).toHaveLength(5);
    expect(snapshot.ready.every((t) => t.goal === title)).toBe(true);
    expect(snapshot.tuning?.areas).toEqual([{ id: "goal:" + goal, label: title }]);
    expect(cursors).toHaveLength(3);
    expect(cursors.every((c) => c.rowsWritten === 0)).toBe(true);
    // Two quadratic regressions scanned 250k links and 250k results respectively.
    expect(cursors[0].rowsRead).toBeLessThan(15_000);
    const result = crypto.randomUUID();
    sql.exec("INSERT INTO goal_result VALUES(?,?,?,5,NULL)", goal, result, "2026-12-19");
    expect(ranker.read(zone, now).ready[0].goal).toBe(title);
    sql.exec("UPDATE goal_result SET day=? WHERE id=?", day, result);
    expect(ranker.read(zone, now, true).tuning?.areas).toEqual([]);
    sql.exec("UPDATE goal_result SET value=3 WHERE id=?", result);
    expect(ranker.read(zone, now).ready[0].goal).toBe(title);
  });
});

it("reserves tomorrow's first commitment even for a 23:45 read and keeps an overnight habit", async () => {
  await fixture((sql) => {
    const add = (data: object) => {
      const id = crypto.randomUUID();
      sql.exec(
        "INSERT INTO task(id,document) VALUES(?,?)",
        id,
        JSON.stringify({ ...fields, id, ...data }),
      );
    };
    const schedule = { type: "fixed", start: "2026-12-19T05:05:00Z", end: "2026-12-19T06:00:00Z" };
    add({ kind: "event", title: "Airport ride", schedule, currentDay: "2026-12-19" });
    add({ title: "A long task", durationMinutes: 60 });
    add({ title: "Call", durationMinutes: 10 });
    const ranker = new PlannerPriorities(new PriorityStore(sql));
    expect(ranker.read(zone, Date.parse("2026-12-19T04:45Z")).ready[0].title).toBe("Call");
    add({
      title: "Stretch",
      seriesId: crypto.randomUUID(),
      occurrenceDay: day,
      schedule: { ...schedule, start: "2026-12-19T04:50:00Z", end: "2026-12-19T05:04:00Z" },
    });
    expect(ranker.read(zone, Date.parse("2026-12-19T05:01Z")).ready[0].title).toBe("Stretch");
    expect(
      ranker.read(zone, Date.parse("2026-12-19T05:04Z")).ready.map((t) => t.title),
    ).not.toContain("Stretch");
  });
});
