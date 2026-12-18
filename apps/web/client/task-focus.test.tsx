import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import type { Task } from "@2do/api/plan";
import { quickDays } from "./task-actions.ts";
import { TaskInspector } from "./task-dialog.tsx";
import { taskHref, taskRoute } from "./task-navigation.ts";
import { TaskPage } from "./task-page.tsx";

const item: Task = {
  id: crypto.randomUUID(),
  title: "Work on report",
  revision: 4,
  kind: "task",
  status: "planned",
  completed: false,
  durationMinutes: 45,
  parentId: null,
  schedule: null,
  tags: ["School"],
};

it("round-trips task, graph, date, filter and backlog state in a shareable URL", () => {
  const original = new URL(
    "https://planner.test/app/week?date=2027-01-05&backlog=1&tag=School#notes",
  );
  const graph = new URL(taskHref(original, { id: item.id, graph: true }), original);
  expect(taskRoute(graph)).toEqual({ id: item.id, graph: true });
  const details = new URL(taskHref(graph, { id: item.id, graph: false }), original);
  expect(taskRoute(details)).toEqual({ id: item.id, graph: false });
  expect(details.searchParams.has("graph")).toBe(false);
  expect(taskHref(details, null)).toBe(original.pathname + original.search + original.hash);
  expect(taskRoute(new URL("/app/day?task=" + item.id, original))).toEqual({
    id: item.id,
    graph: false,
  });
  for (const path of [
    "/app/week?task=..",
    "/app/settings?task=" + item.id,
    "/app/agents/item/a?task=" + item.id,
  ])
    expect(taskRoute(new URL(path, original))).toBeNull();
});

it("offers only meaningful quick moves and leaves rich schedules untouched", () => {
  const today = new Date(2027, 0, 3); // Sunday
  expect(quickDays({ ...item, currentDay: "2027-01-03" }, today)).toEqual([
    { label: "Tomorrow", date: "2027-01-04" },
    { label: "Backlog", date: null },
  ]);
  expect(quickDays(item, new Date(2027, 0, 4))).toEqual([
    { label: "Today", date: "2027-01-04" },
    { label: "Tomorrow", date: "2027-01-05" },
    { label: "Next Monday", date: "2027-01-11" },
  ]);
  const fixed = {
    type: "fixed",
    start: "2027-01-05T12:00:00Z",
    end: "2027-01-05T13:00:00Z",
  } as const;
  const exceptions: Partial<Task>[] = [
    { kind: "event" },
    { status: "cancelled" },
    { status: "completed", completed: true },
    { schedule: fixed },
    { schedule: { ...fixed, type: "window" } },
    { schedule: { type: "day", date: "2027-01-05", endDateExclusive: "2027-01-07" } },
    { workSessions: [{ ...fixed, pinned: true }] },
    { seriesId: crypto.randomUUID() },
    { recurrence: { frequency: "daily", timeZone: "UTC", interval: 1 } },
  ];
  for (const other of exceptions) expect(quickDays({ ...item, ...other }, today)).toEqual([]);
});

function render(task: Task, graph = false) {
  const ok = async () => true;
  const noop = () => {};
  const child = {
    ...item,
    id: crypto.randomUUID(),
    title: "Draft introduction",
    parentId: task.id,
  };
  const tasks = task.kind === "task" ? [task, child] : [task];
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <TaskPage task={task} close={noop} openChat={noop}>
        <TaskInspector
          task={task}
          plan={{ tasks, edges: [], revision: 4 }}
          busy={false}
          day="2027-01-03"
          graph={graph}
          showGraph={noop}
          select={noop}
          close={noop}
          openPlugins={noop}
          error=""
          mutate={{
            createTask: ok,
            updateTask: ok,
            deleteTask: ok,
            addDependency: ok,
            removeDependency: ok,
          }}
        />
      </TaskPage>
    </QueryClientProvider>,
  );
}

it("puts the task in its own main view and keeps advanced editors out of the initial form", () => {
  const html = render(item);
  expect(html).toContain('<main id="task-inspector"');
  expect(html).toContain("Back to planner");
  expect(html).toContain("Copy task link");
  expect(html).toContain("Quick chat");
  expect(html).toContain("Draft introduction");
  expect(html).toContain("Remove tag School");
  expect(html).toContain("Supports goal");
  expect(html).toContain("Status for Work on report");
  expect(html).toContain("Remind me about Work on report");
  expect(html).toContain("Edit task");
  expect(html).not.toContain("Deadline event");
  expect(html).not.toContain("Prerequisite task");
  expect(html).not.toContain("Loading original input");
});

it("keeps events free of completion and task-only actions and skips editors on graph deep links", () => {
  const event = render({ ...item, kind: "event" });
  expect(event).toContain("Edit event");
  expect(event).toContain("Meeting details");
  expect(event).not.toContain("Status for Work on report");
  expect(event).not.toContain("Subtasks of Work on report");
  expect(event).not.toContain("Supports goal");
  const graph = render(item, true);
  expect(graph).toContain("Dependencies, prerequisites first");
  expect(graph).not.toContain("Subtasks of Work on report");
  expect(graph).not.toContain("Loading types");
});
