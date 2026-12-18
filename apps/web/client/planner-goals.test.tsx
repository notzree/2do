import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it } from "vite-plus/test";
import { goalChange, type GoalType, type PlannerGoal } from "@2do/api/goals";
import type { Task } from "@2do/api/plan";
import { availableGoalTasks, goalEdit, goalMeter, goalStatus, taskCounts } from "./goal-model.ts";
import GoalInspector from "./goal-inspector.tsx";
import GoalForm from "./goal-form.tsx";
import { GoalsPage } from "./goal-settings.tsx";
import { plannerGoalsQuery, saveGoalResponse } from "./planner-goal-query.ts";
import { planKey } from "./query.ts";

const goal: PlannerGoal = {
  id: crypto.randomUUID(), title: "Finish my database course", revision: crypto.randomUUID(),
  timeZone: "America/Toronto", nextCheckIn: null, targetDate: null,
  manualAchievement: false, achieved: false, dailyMetric: null, subtype: null, progress: null, checkIns: [],
  links: [{
    taskId: crypto.randomUUID(), title: "Review SQL query plans", completed: true,
    status: "completed", role: "contributes",
  }],
};
const measured: PlannerGoal = {
  ...goal, measurement: { comparison: "atMost", target: 25, samples: 2, unit: "minutes" },
  results: [
    { id: crypto.randomUUID(), taskId: null, value: 25, day: "2026-11-01" },
    { id: crypto.randomUUID(), taskId: null, value: 26, day: "2026-11-02" },
    { id: crypto.randomUUID(), taskId: null, value: 20, day: "2026-11-20" },
  ],
};
const noop = () => {};

function inspect(item: PlannerGoal, client = new QueryClient()) {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <GoalInspector goal={item} edit={noop} inspect={noop} />
    </QueryClientProvider>,
  );
}

it("shows compact progress while keeping a fully supported manual goal active", () => {
  const client = new QueryClient();
  client.setQueryData(plannerGoalsQuery.queryKey, [goal]);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <GoalsPage inspect={noop} openPlugins={noop} />
    </QueryClientProvider>,
  );
  expect(html).toContain("Finish my database course");
  expect(html).toContain("Manual check-ins");
  expect(html).toContain("1 of 1 task done");
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain("<progress");
  expect(html).not.toContain("Supporting tasks");
  expect(html).not.toContain("<input");
  expect(client.getQueryState(planKey)).toBeUndefined();
});

it("renders task links and check-in actions before editors, with no task graph or search query", () => {
  const client = new QueryClient();
  const html = inspect(goal, client);
  expect(html).toContain("Mark achieved");
  expect(html).toContain("Add task");
  expect(html).toContain("Link existing");
  expect(html).toContain("Check in");
  expect(html).toContain('href="/app/goals?task=' + goal.links[0].taskId + '"');
  expect(html).toContain('aria-label="Role for Review SQL query plans"');
  expect(html).toContain('aria-label="Unlink Review SQL query plans"');
  expect(html).not.toContain("<textarea");
  expect(html).not.toContain("New supporting task");
  expect(html).not.toContain("Choose a task");
  expect(html).not.toContain("planner-picker");
  expect(client.getQueryCache().getAll()).toHaveLength(0);
});

it("distinguishes automatic achievement from manual achievement and preserves cancelled history", () => {
  const auto: PlannerGoal = {
    ...goal, achieved: true, links: [
      { ...goal.links[0], role: "satisfies" },
      { ...goal.links[0], taskId: crypto.randomUUID(), title: "Read slides", status: "cancelled", completed: false },
    ],
  };
  expect(taskCounts(auto.links)).toEqual({ done: 1, total: 1, cancelled: 1 });
  expect(goalStatus(auto)).toBe("Completed by a linked task");
  const html = inspect(auto);
  expect(html).toContain("Read slides");
  expect(html).toContain("Cancelled");
  expect(html).not.toContain("Reopen goal");
  expect(html).not.toContain("Mark achieved");
  expect(inspect({ ...goal, achieved: true, manualAchievement: true })).toContain("Reopen goal");
});

it("counts measured results through the selected civil date including the threshold", () => {
  expect(goalMeter(measured, "2026-11-02")).toEqual({ done: 1, total: 2, unit: "results" });
  expect(goalMeter(measured, "2026-11-20")?.done).toBe(2);
  expect(goalMeter({ ...measured, measurement: { ...measured.measurement!, comparison: "atLeast" } }, "2026-11-02")?.done).toBe(2);
  const html = inspect(measured);
  expect(html).toContain("Record result");
  expect(html).toContain("Review by date");
  expect(html).not.toContain('name="value"');
});

it("shows the newest check-ins first and keeps older notes out of the compact view", () => {
  const item = { ...goal, checkIns: ["First note", "Recent note", "Latest note"].map((note, day) => ({
    at: "2026-11-0" + (day + 1) + "T15:00:00.000Z", note,
  })) };
  const html = inspect(item);
  expect(html).not.toContain("First note");
  expect(html).toContain("Show all 3 check-ins");
  expect(html.indexOf("Latest note")).toBeLessThan(html.indexOf("Recent note"));
});

it("allows a title-only goal and preserves unavailable plugin or daily rules when editing", () => {
  const title = new FormData();
  title.set("title", "  Learn SQL  ");
  const base = { action: "edit", title: "Learn SQL", targetDate: null, nextCheckIn: null };
  expect(goalEdit(title, "")).toEqual({ ...base, subtype: null, measurement: null });
  expect(goalEdit(title, "fitness.custom")).toEqual(base);
  expect(goalEdit(title, "", undefined, { ...goal, dailyMetric: "fitness.steps" })).toEqual(base);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <GoalForm close={noop} />
    </QueryClientProvider>,
  );
  expect(html).toContain("What do you want to achieve?");
  expect(html).toContain("Check-ins");
  expect(html).not.toContain('name="target"');
});

it("keeps comparison, number, observations, dates and plugin criteria in their distinct fields", () => {
  const form = new FormData();
  for (const [k, v] of Object.entries({
    title: "Run faster", unit: "min", comparison: "atMost", samples: "2", target: "25",
    targetDate: "2027-01-01", nextCheckIn: "2026-12-20", "field-distance": "5", "field-month": "2026-12",
  })) form.set(k, v);
  expect(goalChange.parse(goalEdit(form, "measurement"))).toMatchObject({
    measurement: { unit: "min", comparison: "atMost", samples: 2, target: 25 }, subtype: null,
    targetDate: "2027-01-01", nextCheckIn: "2026-12-20",
  });
  const type: GoalType = {
    id: "fitness.custom", label: "Running", version: 2,
    fields: [
      { key: "distance", kind: "number", label: "Distance", min: 1 },
      { key: "month", kind: "month", label: "Month" },
    ],
  };
  expect(goalChange.parse(goalEdit(form, type.id, type))).toMatchObject({
    subtype: { typeId: type.id, version: 2, data: { distance: 5, month: "2026-12" } }, measurement: null,
  });
});

it("filters out already linked tasks and events while preserving duplicate titles by ID", () => {
  const task: Task = {
    id: goal.links[0].taskId, title: "Study", revision: 2, completed: false, status: "planned",
    durationMinutes: 30, parentId: null, kind: "task", schedule: null,
  };
  const later = { ...task, id: crypto.randomUUID(), status: "completed" as const, completed: true };
  const open = { ...task, id: crypto.randomUUID() };
  expect(availableGoalTasks([
    task, { ...task, id: crypto.randomUUID(), kind: "event" }, later, open,
  ], goal.links)).toEqual([open, later]);
});

it("updates the returned goal without refetching every report or losing other cached goals", async () => {
  const client = new QueryClient();
  const other = { ...goal, id: crypto.randomUUID() };
  const unrelated = ["planner", "reports", "goal-progress", other.id, "2027-01-01"];
  const own = ["planner", "reports", "goal-progress", goal.id, "2027-01-01"];
  client.setQueryData(plannerGoalsQuery.queryKey, [goal, other]);
  client.setQueryData(own, {});
  client.setQueryData(unrelated, {});
  const saved = { ...goal, revision: crypto.randomUUID(), nextCheckIn: "2027-01-12" };
  await saveGoalResponse(client, saved);
  expect(client.getQueryData(plannerGoalsQuery.queryKey)).toEqual([saved, other]);
  expect(client.getQueryState(plannerGoalsQuery.queryKey)?.isInvalidated).toBe(false);
  expect(client.getQueryState(own)?.isInvalidated).toBe(true);
  expect(client.getQueryState(unrelated)?.isInvalidated).toBe(false);
  const created = { ...goal, id: crypto.randomUUID() };
  await saveGoalResponse(client, created);
  expect(client.getQueryData(plannerGoalsQuery.queryKey)).toEqual([created, saved, other]);
});
