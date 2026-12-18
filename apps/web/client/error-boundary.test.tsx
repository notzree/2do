import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import { plan as planSchema, task as taskSchema } from "@2do/api/plan";
import { TaskList } from "./agenda.tsx";
import { ErrorBoundary } from "./error-boundary.tsx";
import type { Mutate } from "./use-plan.ts";

it("renders children normally, captures errors via getDerivedStateFromError, and resets on resetKey change (M17)", () => {
  expect(
    renderToStaticMarkup(
      <ErrorBoundary label="Planner">
        <p>Healthy view</p>
      </ErrorBoundary>,
    ),
  ).toContain("Healthy view");

  const boom = new Error("render boom");
  expect(ErrorBoundary.getDerivedStateFromError(boom)).toEqual({ error: boom });

  const boundary = new ErrorBoundary({
    label: "Workspace",
    resetKey: "week",
    children: <p>Recovered</p>,
  });
  boundary.state = { error: boom };
  const fallbackMarkup = renderToStaticMarkup(boundary.render() as React.ReactElement);
  expect(fallbackMarkup).toContain('role="alert"');
  expect(fallbackMarkup).toContain("Workspace encountered an unexpected error.");
  expect(fallbackMarkup).toContain("Try again");
  expect(fallbackMarkup).toContain("Reload");

  const setState = vi.fn();
  boundary.setState = setState as unknown as typeof boundary.setState;
  Object.assign(boundary, {
    props: { label: "Workspace", resetKey: "settings", children: <p>Recovered</p> },
  });
  boundary.componentDidUpdate({
    label: "Workspace",
    resetKey: "week",
    children: <p>Recovered</p>,
  });
  expect(setState).toHaveBeenCalledWith({ error: null });
});

it("renders TaskList safely when plan.edges contains a dangling prerequisite reference (M19)", () => {
  const realPrereq = taskSchema.parse({
    id: crypto.randomUUID(),
    revision: 1,
    parentId: null,
    title: "Draft outline",
    status: "planned", completed: false,
    kind: "task",
    schedule: null,
    durationMinutes: null,
  });
  const dependent = taskSchema.parse({
    id: crypto.randomUUID(),
    revision: 1,
    parentId: null,
    title: "Publish post",
    status: "planned", completed: false,
    kind: "task",
    schedule: null,
    durationMinutes: null,
  });
  const plan = planSchema.parse({
    revision: 1,
    tasks: [realPrereq, dependent],
    edges: [
      { from: crypto.randomUUID(), to: dependent.id },
      { from: realPrereq.id, to: dependent.id },
    ],
  });
  const mutate = {
    updateTask: vi.fn(),
  } as unknown as Mutate;

  const markup = renderToStaticMarkup(
    <TaskList
      tasks={[dependent]}
      plan={plan}
      busy={false}
      mutate={mutate}
      open={() => {}}
    />,
  );
  expect(markup).toContain("Publish post");
  expect(markup).toContain("Waiting on Draft outline");
});
