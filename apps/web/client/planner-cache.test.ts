import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vite-plus/test";
import { refreshObservedPlan, refreshPlannerChange, type PlannerChange } from "./planner-cache.ts";

const entries = {
  tasks: [["planner", "tasks"], { tasks: [{ id: "child", parentId: "task" }] }],
  details: [["planner", "details", "task"], {}],
  child: [["planner", "details", "child"], {}],
  other: [["planner", "details", "other"], {}],
  summaries: [["planner", "summaries", ["other", "task"]], []],
  unrelatedBatch: [["planner", "summaries", ["other"]], []],
  capture: [["planner", "capture", "task"], null],
  review: [["planner", "review"], []],
  recent: [["planner", "review", "recent"], [{ taskId: "task" }]],
  page: [["planner", "day", "2026-11-25"], {}],
  plugins: [["planner", "plugins"], []],
  settings: [["planner", "report-settings"], {}],
  metrics: [["planner", "reports", "metrics"], []],
  series: [["planner", "reports", "series", "protein"], {}],
  history: [["planner", "reports", "history", "2026-11-25"], []],
} as const;

async function invalidated(change: PlannerChange, measured = false) {
  const client = new QueryClient();
  for (const [key, data] of Object.values(entries)) client.setQueryData(key, data);
  await refreshPlannerChange(client, change, measured);
  return Object.entries(entries)
    .filter(([, [key]]) => client.getQueryState(key)?.isInvalidated)
    .map(([name]) => name);
}

it("refreshes task details, its summary batches and matching proposals on a rename", async () => {
  expect(await invalidated({ kind: "update", id: "task" })).toEqual([
    "tasks", "details", "summaries", "recent",
  ]);
});

it("refreshes report totals for measured tasks without reloading metric definitions or settings", async () => {
  expect(await invalidated({ kind: "update", id: "task" }, true)).toEqual([
    "tasks", "details", "summaries", "recent", "series", "history",
  ]);
});

it("refreshes reparented children on deletion and only the plan for dependency edits", async () => {
  expect(await invalidated({ kind: "delete", id: "task" }, true)).toEqual([
    "tasks", "details", "child", "summaries", "capture", "review", "recent", "series", "history",
  ]);
  expect(await invalidated({ kind: "dependency" })).toEqual(["tasks"]);
});

it("refreshes both review lists when a decision changes a task's schedule", async () => {
  expect(await invalidated({ kind: "reviewSchedule", id: "task" }, true)).toEqual([
    "tasks", "details", "summaries", "review", "recent", "series", "history",
  ]);
});

it("refreshes nested details, summaries and measurements on completion", async () => {
  const client = new QueryClient();
  client.setQueryData(entries.tasks[0], { tasks: [
    { id: "leaf", parentId: "child" }, { id: "child", parentId: "task" },
  ] });
  const keys = [entries.child[0], ["planner", "details", "leaf"], ["planner", "summaries", ["leaf"]], entries.history[0]];
  for (const key of [...keys, entries.other[0]]) client.setQueryData(key, {});
  await refreshPlannerChange(client, { kind: "update", id: "task", completing: true }, false);
  for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  expect(client.getQueryState(entries.other[0])?.isInvalidated).toBe(false);
});

it("refreshes all cached windows, child details and habit progress from a weekly task write", async () => {
  const client = new QueryClient();
  const first = ["planner", "tasks", "window", { from: "2026-12-13", to: "2026-12-20" }];
  const second = ["planner", "tasks", "window", { from: "2026-12-20", to: "2026-12-27" }];
  const habits = ["planner", "habits", "2026-12-17"];
  client.setQueryData(first, { tasks: [{ id: "child", parentId: "task", revision: 2 }] });
  client.setQueryData(second, { tasks: [{ id: "child", parentId: "task", revision: 1 }] });
  client.setQueryData(entries.child[0], {});
  client.setQueryData(habits, []);
  await refreshPlannerChange(client, { kind: "update", id: "task", completing: true }, false);
  for (const key of [first, second, entries.child[0], habits]) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
});

it("refreshes recommendation and tag views when inferred task fields settle", async () => {
  const client = new QueryClient();
  const affected = [
    entries.tasks[0], ["planner", "tasks", "window", "2030-03-14"],
    ["planner", "priorities"], ["planner", "tags"], ["planner", "habits"],
    ["planner", "overview"], ["planner", "reports", "planner-goals"],
  ];
  for (const key of [...affected, entries.page[0], entries.summaries[0]]) client.setQueryData(key, {});
  await refreshObservedPlan(client);
  for (const key of affected) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  for (const key of [entries.page[0], entries.summaries[0]]) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
});
