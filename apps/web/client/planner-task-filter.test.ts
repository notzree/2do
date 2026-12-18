import { expect, it } from "vite-plus/test";
import { task as taskSchema } from "@2do/api/plan";
import { taskSummary } from "@2do/api/task-summaries";
import { matchingTasks, notebookTaskGroup, readSubtypeFilter, withSubtypeFilter } from "./planner-task-filter.ts";

function task(title: string, fields: object = {}) {
  return taskSchema.parse({ id: crypto.randomUUID(), title, revision: 1, kind: "task", parentId: null,
    schedule: null, durationMinutes: null, status: "planned", completed: false, ...fields });
}

it("matches selected subtype identities across manual and inferred attachments", () => {
  const tasks = ["Expense", "Meal", "Both", "Untyped", "No summary"].map(name => task(name));
  const expense = { typeId: "budgeting.expense", label: "Expense", source: "manual" };
  const meal = { typeId: "nutrition.meal", label: "Meal", source: "automatic" };
  const summaries = new Map([[expense], [meal], [expense, meal], []].map((types, i) => [
    tasks[i].id, taskSummary.parse({ id: tasks[i].id, types, classification: "idle", prompts: [], inlays: [] }),
  ]));
  const ids = [expense.typeId, meal.typeId];
  expect(matchingTasks(tasks, summaries, { ids, match: "all" })).toEqual([tasks[2]]);
  expect(matchingTasks(tasks, summaries, { ids, match: "any" })).toEqual(tasks.slice(0, 3));
  expect(matchingTasks(tasks, summaries, { ids: [], match: "all" })).toBe(tasks);
});

it("includes referenced tasks, their independently matching children and carryover history", () => {
  const day = new Date(2026, 10, 25);
  const parent = task("Referenced on a different day", { schedule: { type: "day", date: "2026-12-04" } });
  const child = task("Undated child", { parentId: parent.id });
  const moved = task("Moved", { currentDay: "2026-11-26", carriedFrom: ["2026-11-25"] });
  const group = notebookTaskGroup([parent, child, moved, task("Other")], day, {
    type: "doc", content: [parent, moved].map(t => ({ type: "taskRef", attrs: { id: t.id } })),
  });
  expect(group.rows).toHaveLength(2);
  expect(group.rows).toEqual(expect.arrayContaining([child, parent]));
  expect(group.carried).toEqual([moved]);
});

it("round-trips multi-select filters and clears them without losing the view or date", () => {
  const base = "/app/week?date=2026-11-25";
  const filter = { ids: ["nutrition.meal", "budgeting.expense"], match: "any" as const };
  const href = withSubtypeFilter(base, filter);
  expect(readSubtypeFilter(new URL(href, "https://planner.local").searchParams)).toEqual(filter);
  expect(withSubtypeFilter(href, { ids: [], match: "all" })).toBe(base);
});

it("combines normalized tags and goal links even without plugin summaries",()=>{
  const linked=task("Study",{tags:["School"]});
  const lecture=task("Lecture",{kind:"event",tags:["school"]});
  const unrelated=task("Other");
  const goals=new Map([["demo",new Set([linked.id])]]);
  const filter=readSubtypeFilter(new URLSearchParams("tag=School&goal=demo"));
  expect(matchingTasks([linked,lecture,unrelated],new Map(),filter,goals)).toEqual([linked]);
  expect(matchingTasks([linked,lecture,unrelated],new Map(),{...filter,match:"any"},goals)).toEqual([linked,lecture]);
  expect(withSubtypeFilter("/app/week?date=2026-12-17",filter)).toEqual("/app/week?date=2026-12-17&tag=School&goal=demo");
});
