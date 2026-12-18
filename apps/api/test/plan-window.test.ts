import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import { dayPages, emptyPage } from "../src/interfaces/notebook.ts";
import { task, plan } from "../src/interfaces/plan.ts";
import { planWindow } from "../src/interfaces/planning.ts";
import { PlanWindowStore } from "../src/db/plan-window.ts";

function planner() {
  const stub = env.USER_PLANNER.getByName(crypto.randomUUID());
  const request = (path: string, method = "GET", body?: object) =>
    stub.fetch("https://planner.test/api/" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    });
  async function read(path: string, method?: string, body?: object) {
    const response = await request(path, method, body);
    expect(response.ok, response.url).toBe(true);
    return response.status === 204 ? null : response.json();
  }
  return {
    stub,
    request,
    read,
    create: async (title: string, data: object = {}) =>
      task.parse(await read("tasks", "POST", { title, ...data })),
    window: async (from = "2030-03-10", to = "2030-03-17", zone = "America/Toronto") =>
      planWindow.parse(
        await read("planning/window?" + new URLSearchParams({ from, to, timeZone: zone }), "POST"),
      ),
  };
}

const day = (date: string, endDateExclusive?: string) => ({ type: "day", date, endDateExclusive });
const fixed = (start: string, end: string) => ({ type: "fixed", start, end });

it("loads only requested days, with correct revisions, public empty-day semantics and planner isolation", async () => {
  const { request, read } = planner();
  const note = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Lab" }] }],
  };
  await read("days/2030-03-12", "PUT", { ...emptyPage(), doc: note, newTasks: [] });
  const batch = "days?dates=2030-03-13,2030-03-12,2030-03-10";
  expect(dayPages.parse(await read(batch))).toEqual([
    { date: "2030-03-13", page: emptyPage() },
    { date: "2030-03-12", page: { version: 1, doc: note, revision: 1 } },
    { date: "2030-03-10", page: emptyPage() },
  ]);
  expect(dayPages.parse(await planner().read(batch)).every((entry) => !entry.page.revision)).toBe(
    true,
  );
  const dates = Array.from({ length: 8 }, (_, i) => "2030-03-1" + i);
  expect((await request("days?dates=" + dates.slice(0, 7))).status).toBe(200);
  for (const bad of ["", "2030-02-29", "2030-03-12,2030-03-12", dates.join(",")])
    expect((await request("days?dates=" + bad)).status).toBe(400);
});

it("respects local DST boundaries, spans, deadlines, sessions and unassigned counts", async () => {
  const { create, read, window } = planner();
  await create("Earlier", { schedule: day("2030-03-09") });
  await create("On boundary", { schedule: day("2030-03-10") });
  await create("After", { schedule: day("2030-03-17") });
  await create("All week", { schedule: day("2030-03-03", "2030-03-20") });
  await create("Just before", { schedule: day("2030-03-02", "2030-03-10") });
  await create("Overnight", { schedule: fixed("2030-03-10T04:30:00Z", "2030-03-10T06:00:00Z") });
  await create("Ends at midnight", {
    schedule: fixed("2030-03-10T04:00:00Z", "2030-03-10T05:00:00Z"),
  });
  await create("Midnight deadline", {
    due: { type: "time", at: "2030-03-10T05:00:00Z", timeZone: "UTC" },
  });
  await create("Outside deadline", {
    due: { type: "time", at: "2030-03-17T04:00:00Z", timeZone: "UTC" },
  });
  await create("One long session", {
    workSessions: [{ ...fixed("2030-03-03T03:00:00Z", "2030-03-20T03:00:00Z"), pinned: true }],
  });
  await create("Unassigned", { backlog: true });
  await create("Cancelled", { backlog: true, status: "cancelled" });
  const result = await window();
  expect(result.tasks.map((t) => t.title).sort()).toEqual([
    "All week",
    "Midnight deadline",
    "On boundary",
    "One long session",
    "Overnight",
  ]);
  expect(result.backlogCount).toBe(3);
  expect(result.revision).toBe(plan.parse(await read("tasks")).revision);
  expect((await planner().window()).tasks).toEqual([]);
});

it("includes cross-week notebook references, descendants and prerequisite order without unrelated siblings", async () => {
  const { create, read, window } = planner();
  const outside = { schedule: day("2030-01-01") };
  const parent = await create("A", outside);
  const item = await create("B", { parentId: parent.id, schedule: day("2030-03-11") });
  await create("Sibling", { parentId: parent.id, ...outside });
  const sub = await create("C", { parentId: item.id });
  const prev = await create("D", outside);
  const ref = await create("E", outside);
  const graph = await create("F", outside);
  const next = await create("G", outside);
  await read("dependencies/" + prev.id + "/" + item.id, "PUT");
  await read("dependencies/" + graph.id + "/" + next.id, "PUT");
  const doc = {
    type: "doc",
    content: [
      { type: "taskRef", attrs: { id: ref.id } },
      { type: "graphRef", attrs: { id: graph.id } },
    ],
  };
  await read("days/2030-03-15", "PUT", { ...emptyPage(), doc, newTasks: [] });
  const result = await window();
  const all = plan.parse(await read("tasks"));
  expect(result.tasks).toEqual(all.tasks.filter((t) => t.title !== "Sibling"));
  expect(result.edges).toEqual(all.edges);
  expect(result.tasks).toContainEqual(sub);
});

it("moves the projection on edits and carryover, survives restarts, and removes deleted placements", async () => {
  const { create, window, read, stub } = planner();
  const item = await create("Prepare", { schedule: day("2030-03-11") });
  expect((await window()).tasks).toHaveLength(1);
  const changed = task.parse(
    await read("tasks/" + item.id, "PATCH", {
      revision: item.revision,
      schedule: day("2030-05-01"),
    }),
  );
  expect((await window()).tasks).toHaveLength(0);
  await runInDurableObject(stub, (_, ctx) => {
    const sql = ctx.storage.sql;
    sql.exec(
      "UPDATE task SET document = json_set(document, '$.carriedFrom', json_array('2030-03-11')) WHERE id = ?",
      item.id,
    );
    // Exercise migration of an existing planner as well as the live trigger.
    expect(sql.exec("SELECT * FROM planner_date").toArray()).toHaveLength(2);
    sql.exec(
      "DROP TRIGGER planner_date_insert; DROP TRIGGER planner_date_update; DROP INDEX planner_backlog; DROP TABLE planner_date",
    );
  });
  await evictDurableObject(stub);
  expect((await window()).tasks).toEqual([{ ...changed, carriedFrom: ["2030-03-11"] }]);
  await read("tasks/" + item.id, "DELETE");
  await runInDurableObject(stub, (_, ctx) => {
    const store = new PlanWindowStore(ctx.storage.sql);
    store.migrate();
    expect(ctx.storage.sql.exec("SELECT * FROM planner_date").toArray()).toHaveLength(0);
  });
});

it("materializes only the requested future repeats, with stable identities and enforced window limits", async () => {
  const { request, create, window, read } = planner();
  await create("Gym", {
    schedule: day("2030-01-01"),
    recurrence: { frequency: "daily", interval: 1, timeZone: "UTC" },
  });
  const result = await window("2050-07-01", "2050-07-08");
  expect(result.tasks).toHaveLength(7);
  expect(await window("2050-07-01", "2050-07-08")).toEqual(result);
  expect(
    plan.parse(await read("tasks")).tasks.filter((t) => t.occurrenceDay?.startsWith("2050")),
  ).toHaveLength(7);
  for (const to of ["2030-03-10", "2030-03-09", "2030-04-01"])
    expect(
      (await request("planning/window?from=2030-03-10&to=" + to + "&timeZone=UTC", "POST")).status,
    ).toBe(400);
  expect(
    (await request("planning/window?from=2030-03-10&to=2030-03-31&timeZone=UTC", "POST")).status,
  ).toBe(200);
});

it("does not scan unrelated dated task history to return an ordinary week", async () => {
  const { create, stub } = planner();
  const item = await create("Gym", { schedule: day("2030-03-14") });
  await runInDurableObject(stub, (_, ctx) => {
    const sql = ctx.storage.sql;
    const store = new PlanWindowStore(sql);
    const measure = () =>
      store.read("2030-03-10", "2030-03-17", "2030-03-10T05:00:00Z", "2030-03-17T04:00:00Z");
    const baseline = measure();
    sql.exec(
      `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < 1000)
      INSERT INTO task(id, document)
      SELECT printf('00000000-0000-4000-a000-%012d', n),
        json_set(?, '$.id', printf('00000000-0000-4000-a000-%012d', n), '$.schedule.date', date('2020-01-01', '+'||n||' days'),
          '$.currentDay', date('2020-01-01', '+'||n||' days'))
      FROM seq`,
      JSON.stringify(item),
    );
    const after = measure();
    const full = sql.exec<{ document: string }>("SELECT document FROM task ORDER BY id");
    const wholeTasks = full.toArray().map((row) => JSON.parse(row.document));
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
    console.log("Week read benchmark", {
      beforeRows: full.rowsRead,
      afterRows: after.rowsRead,
      beforeBytes: bytes(wholeTasks),
      afterBytes: bytes(after.tasks),
    });
    expect(after.tasks).toEqual([item]);
    expect(after.rowsRead).toBeLessThanOrEqual(baseline.rowsRead + 10);
    expect(after.rowsRead).toBeLessThan(full.rowsRead / 10);
    expect(bytes(after.tasks)).toBeLessThan(bytes(wholeTasks) / 100);
  });
});
