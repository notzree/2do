import { env, runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vite-plus/test";
import { Temporal } from "@js-temporal/polyfill";
import { decideCapture } from "../src/core/capture-decisions.ts";
import { parsePlannerInput } from "../src/core/core-capture.ts";
import { informationalMail, routeCapture } from "../src/core/model-router.ts";
import { prioritize } from "../src/core/priorities.ts";
import { CoreInput } from "../src/interfaces/core-type.ts";
import type { CoreClassifier } from "../src/interfaces/core-classifier.ts";
import { priorities } from "../src/interfaces/priorities.ts";
import { task, taskTags, type Task } from "../src/interfaces/plan.ts";
import { plannerGoal } from "../src/interfaces/goals.ts";
import type { TitleExtractor } from "../src/extractors/clairic.ts";

const timeZone = "America/Toronto";
function fixture() {
  const stub = env.USER_PLANNER.getByName(crypto.randomUUID());
  const request = (path: string, method = "GET", body?: object) =>
    stub.fetch("https://planner.test/api/" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  async function read(path: string, method?: string, body?: object) {
    const response = await request(path, method, body);
    if (!response.ok) throw new Error(response.status + " " + (await response.text()));
    return response.status === 204 ? null : response.json();
  }
  const top = async () =>
    priorities.parse(await read("planning/priorities?timeZone=America%2FToronto"));
  const create = async (title: string, data: object = {}) =>
    task.parse(await read("tasks", "POST", { title, ...data }));
  const patch = async (t: Task, data: object) =>
    task.parse(await read("tasks/" + t.id, "PATCH", { revision: t.revision, ...data }));
  return { stub, read, top, create, patch, request };
}

it("maintains the planner-local tag index across edits, deletion, search and stale writes", async () => {
  const f = fixture();
  const item = await f.create("Databases", { tags: [" School ", "ECE 356"] });
  expect(await f.read("planning/tags")).toEqual(["ECE 356", "School"]);
  expect(await fixture().read("planning/tags")).toEqual([]);
  expect(await f.read("tasks/search", "POST", { tag: "ＳＣＨＯＯＬ" })).toMatchObject({
    tasks: [{ id: item.id }],
  });
  const changed = await f.patch(item, { tags: ["Waterloo"] });
  expect(
    (await f.request("tasks/" + item.id, "PATCH", { revision: item.revision, tags: ["Lost"] }))
      .status,
  ).toBe(409);
  expect(await f.read("planning/tags")).toEqual(["Waterloo"]);
  expect(await f.read("tasks/search", "POST", { tag: "School" })).toMatchObject({ tasks: [] });
  const emptied = await f.patch(changed, { tags: [] });
  expect(await f.read("planning/tags")).toEqual([]);
  const last = await f.patch(emptied, { tags: ["Last"] });
  await f.read("tasks/" + last.id + "?expectedRevision=" + last.revision, "DELETE");
  expect(await f.read("planning/tags")).toEqual([]);
  for (const bad of [["  "], ["school", "Ｓｃｈｏｏｌ"], ["bad\nlabel"], ["#"], ["a".repeat(41)]])
    expect(taskTags.safeParse(bad).success).toBe(false);
});

it("reacts to prerequisites, dates, goal support, status and email review without running a model", async () => {
  const f = fixture();
  const day = Temporal.Now.plainDateISO(timeZone);
  const today = day.toString();
  const due = { type: "day", date: today };
  const goal = plannerGoal.parse(
    await f.read("planner-goals", "POST", { id: crypto.randomUUID(), title: "Finish school" }),
  );
  const prep = await f.create("Draft outline", { supportsGoalId: goal.id, tags: ["School"] });
  const final = await f.create("Submit report", { due });
  await f.read("dependencies/" + prep.id + "/" + final.id, "PUT");
  await f.create("Already done", { completed: true });
  await f.create("Cancelled", { status: "cancelled" });
  await f.create("Later", { schedule: { type: "day", date: day.add({ days: 1 }).toString() } });
  await runInDurableObject(f.stub, (_, ctx) => {
    ctx.storage.sql.exec(
      `INSERT INTO agent_inbox(id,kind,status,document,createdAt) VALUES(?,?,?,?,?)`,
      "mail-test",
      "proposal",
      "pending",
      JSON.stringify({
        title: "Changed lecture",
        body: "PRIVATE",
        emailMeta: { provider: "gmail" },
      }),
      new Date().toISOString(),
    );
  });
  const first = await f.top();
  expect(first.ready).toMatchObject([{ id: prep.id, goal: goal.title, tags: ["School"] }]);
  expect(first.blocked).toMatchObject([{ id: final.id, blocker: prep.title }]);
  expect(first.mail).toMatchObject([{ title: "Changed lecture" }]);
  expect(JSON.stringify(first)).not.toContain("PRIVATE");
  await f.patch(prep, { status: "completed" });
  await runInDurableObject(f.stub, (_, ctx) => {
    ctx.storage.sql.exec("UPDATE agent_inbox SET status='stale'");
  });
  expect(await f.top()).toMatchObject({
    ready: [{ id: final.id, reason: "Due today" }],
    blocked: [],
    mail: [],
  });
});

it("keeps a habit's contribution and tags on generated tasks without completing a goal", async () => {
  const f = fixture();
  const date = Temporal.Now.plainDateISO(timeZone);
  const goal = plannerGoal.parse(
    await f.read("planner-goals", "POST", { id: crypto.randomUUID(), title: "Get stronger" }),
  );
  const next = date.add({ days: 1 }).toString();
  await f.create("Squats", {
    tags: ["Legs", "Gym"],
    supportsGoalId: goal.id,
    schedule: { type: "day", date: date.toString() },
    recurrence: { frequency: "daily", interval: 1, timeZone, until: next },
  });
  await f.read(
    "planning/calendar-range?from=" + date.toString() + "&to=" + date.add({ days: 2 }).toString(),
    "POST",
  );
  const row = plannerGoal.array().parse(await f.read("planner-goals"))[0];
  expect(row.achieved).toBe(false);
  expect(row.links.map((l) => l.role)).toEqual(["contributes", "contributes"]);
  expect(await f.read("tasks/search", "POST", { tag: "legs", date: next })).toMatchObject({
    tasks: [{ tags: ["Legs", "Gym"] }],
  });
});

it("fits work before an appointment, excludes old habits and preserves unknown durations", () => {
  const now = Date.parse("2026-12-17T15:00:00Z");
  const entry = (title: string, data: Partial<Task> = {}) => ({
    item: task.parse({
      id: crypto.randomUUID(),
      title,
      parentId: null,
      status: "planned",
      completed: false,
      revision: 1,
      schedule: null,
      kind: "task",
      durationMinutes: null,
      ...data,
    }),
    prerequisites: [],
    unlocks: 0,
    openChildren: 0,
    supports: null,
  });
  const result = prioritize(
    [
      entry("Class", {
        kind: "event",
        schedule: { type: "fixed", start: "2026-12-17T15:25:00Z", end: "2026-12-17T16:25:00Z" },
      }),
      entry("Long study", { durationMinutes: 90 }),
      entry("No estimate"),
      entry("Quick task", { durationMinutes: 20 }),
      entry("Previous habit", { seriesId: crypto.randomUUID(), currentDay: "2026-12-16" }),
    ],
    timeZone,
    now,
  );
  expect(result.commitment?.title).toBe("Class");
  expect(result.ready.map((r) => r.title)).toEqual(["Quick task", "Long study", "No estimate"]);
  expect(result.ready[2].minutes).toBeNull();
  expect(result.nextChange).toBe(Date.parse("2026-12-17T15:25:00Z"));
});

it("uses one decision call to resolve tags and suppress unneeded extractions", async () => {
  const classify = vi.fn<CoreClassifier["classify"]>(async ([row]) => [
    {
      id: row.id,
      scores: Object.fromEntries(
        row.candidates.map((c) => [c.typeId, c.typeId === "tag:0" ? 0.96 : 0.01]),
      ),
    },
  ]);
  const input = new CoreInput("task", "Practice calculus");
  const signal = AbortSignal.timeout(5000);
  const decisions = await decideCapture(
    { classify },
    "example",
    input,
    [],
    ["School", "Travel"],
    signal,
  );
  const extract = vi.fn<TitleExtractor>(async () => ({}));
  const result = await parsePlannerInput(
    input,
    { timeZone, splitOutline: true, decisions },
    [],
    extract,
    signal,
  );
  expect(classify).toHaveBeenCalledTimes(1);
  expect(result.coreParsed()).toEqual({ tags: ["School"], inferredTags: true });
  expect(extract).not.toHaveBeenCalled();
  expect(routeCapture({})).toEqual({ timing: true, outline: true });
  expect(informationalMail({ "email.digest_fyi": 1 })).toBe(false);
});

it("compares only measured sessions inside a shared area and exposes correction evidence", async () => {
  const f = fixture();
  const date = "2026-12-14";
  await f.read("task-plugins/fitness", "PUT", { enabled: true });
  const items = await Promise.all(
    [34, 34, 40, 40, null, null].map((_, i) =>
      f.create("Workout " + i, {
        schedule: { type: "day", date },
        status: i === 5 ? "cancelled" : "completed",
        tags: i < 2 || i >= 4 ? ["Gym", "Legs"] : ["Gym", "Push"],
        durationMinutes: 120,
      }),
    ),
  );
  await runInDurableObject(f.stub, (_, ctx) => {
    for (const [i, n] of [34, 34, 40, 40].entries())
      ctx.storage.sql.exec(
        `INSERT INTO plugin_metric_observation(taskId,typeId,sourceKey,metricId,metricVersion,day,value,revision)
        VALUES(?,'fitness.activity','fixture','fitness.minutes',1,?,?,?)`,
        items[i].id,
        date,
        n,
        crypto.randomUUID(),
      );
  });
  const { overview } = await import("../src/interfaces/planning.ts");
  const period = async () =>
    overview.parse(await f.read("planning/overview?from=2026-12-13&to=2026-12-20")).activity;
  const data = await period();
  expect(data.areas.find((row) => row.label === "Legs")).toMatchObject({
    logged: 2,
    completed: 3,
    cancelled: 1,
    minutes: 68,
    comparison: {
      peer: "Gym",
      average: 34,
      otherAverage: 40,
      samples: 2,
      otherSamples: 2,
      percent: -15,
    },
  });
  expect(data.records.find((row) => row.id === items[4].id)?.minutes).toBeNull();
  await f.patch(items[0], { tags: ["Gym"] });
  expect((await period()).areas.find((row) => row.label === "Legs")?.comparison).toBeNull();
});

it("keeps earlier open tabs compatible without downgrading API calls or mutating saved tasks", async () => {
  const { legacyNotebook, legacyResponse } = await import("../src/routes/legacy-planner.ts");
  const browser = { referer: "https://planner.test/app/week" };
  const url = "https://planner.test/api/tasks";
  expect(legacyNotebook(new Request(url, { headers: browser }))).toBe(true);
  expect(legacyNotebook(new Request(url))).toBe(false);
  expect(
    legacyNotebook(new Request(url, { headers: { ...browser, "x-twodo-notebook": "2" } })),
  ).toBe(false);
  const item = await fixture().create("One", { tags: ["Travel"] });
  const output = await legacyResponse(
    "listTasks",
    Response.json(
      { tasks: [item], revision: 12, edges: [] },
      { headers: { "X-Planner-Scope": "tester" } },
    ),
  );
  expect(output.headers.get("X-Planner-Scope")).toBe("tester");
  const data = await output.json<{ tasks: Task[] }>();
  expect(data.tasks[0]).not.toHaveProperty("tags");
  expect(data.tasks[0]).not.toHaveProperty("status");
  expect(item.tags).toEqual(["Travel"]);
});

it("doesn't treat future deadline-only recurring bills as ready daily habits", async () => {
  const f = fixture(),
    today = Temporal.Now.plainDateISO(timeZone);
  await f.create("Bill", {
    due: { type: "day", date: today.add({ months: 1 }).toString() },
    recurrence: { frequency: "monthly", interval: 1, timeZone },
  });
  expect((await f.top()).ready).toEqual([]);
});

it("keeps tag inputs valid in the generated MCP catalog", async () => {
  const { plannerToolRequest } = await import("../src/mcp/server.ts");
  const request = plannerToolRequest("searchTasks", { requestBody: { tag: "School" } });
  expect(await request.json()).toMatchObject({ tag: "School" });
  const create = plannerToolRequest("createTask", {
    requestBody: { title: "Study", tags: ["School", "Labs"] },
  });
  expect(await create.json()).toMatchObject({ tags: ["School", "Labs"] });
});
