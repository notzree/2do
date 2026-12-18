import { TaskCheckbox, TaskStatusPicker } from "./task-status-picker.tsx";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { task as taskSchema } from "@2do/api/plan";
import { TaskHints, WeekTaskHints } from "./task-hints.tsx";

it("offers details on a task even before any optional prompts are eligible", () => {
  const task = taskSchema.parse({
    id: crypto.randomUUID(),
    revision: 1,
    parentId: null,
    title: "Dinner",
    status: "planned", completed: false,
    kind: "task",
    schedule: null,
    durationMinutes: null,
  });
  const markup = renderToStaticMarkup(<TaskHints task={task} update={async () => true} busy={false} inspect={() => {}} title="Dinner" />);
  expect(markup).toContain('data-task-enrich="true"');
  expect(markup).toContain('aria-expanded="false"');
  expect(markup).toContain("Details");
});

it("keeps each workflow status in the pill for its own type", () => {
  const task = taskSchema.parse({
    id: crypto.randomUUID(), revision: 1, parentId: null, title: "Conference", status: "planned", completed: false,
    kind: "task", schedule: null, durationMinutes: null,
  });
  const summaries = new Map([[task.id, {
    id: task.id, classification: "idle" as const, inlays: [], prompts: [],
    types: [
      { typeId: "budgeting.expense", label: "Expense", source: "manual" as const, status: "Logged" },
      { typeId: "productivity.work-session", label: "Work session", source: "manual" as const, status: "Planned" },
    ],
  }]]);
  const markup = renderToStaticMarkup(
    <WeekTaskHints hints={{ summaries, failed: [] }}>
      <TaskHints task={task} update={async () => true} busy={false} title={task.title} inspect={() => {}} />
    </WeekTaskHints>,
  );
  expect(markup).toContain('aria-label="Inspect Expense · Logged · User-selected"');
  expect(markup).toContain('aria-label="Inspect Work session · Planned · User-selected"');
  expect(markup).toContain('class="hint-chip-status">Logged</span>');
  expect(markup).toContain('class="hint-chip-status">Planned</span>');
  expect(markup).toContain('aria-label="Expand details for Conference. Details"');
});

it("keeps a dedicated inspector action and cancellation label on rows, with status controls for tasks only", () => {
  const task = taskSchema.parse({
    id: crypto.randomUUID(), revision: 1, parentId: null, title: "Library visit",
    kind: "task", status: "cancelled", completed: false, schedule: null, durationMinutes: null,
  });
  const row = (item: typeof task) => renderToStaticMarkup(
    <TaskHints task={item} update={async () => true} busy={false} title={item.title} inspect={() => {}} />,
  );
  const collapsed = row(task);
  expect(collapsed).toContain('aria-label="Inspect Library visit"');
  expect(collapsed).toContain('Cancelled');
  expect(collapsed).not.toContain('<select');
  const controls = (item: typeof task) => renderToStaticMarkup(<>
    <TaskCheckbox task={item} update={async () => true} busy={false} />
    <TaskStatusPicker task={item} update={async () => true} busy={false} />
  </>);
  const html = controls(task);
  expect(html).toContain('aria-label="Mark Library visit complete"');
  expect(html).toContain('aria-label="Status for Library visit"');
  expect(html).toContain('<option value="cancelled" selected="">Cancelled</option>');
  expect(html).toContain('<option value="planned">Planned</option>');
  expect(html).toContain('<option value="completed">Completed</option>');
  expect(controls({ ...task, kind: "event", status: "planned" })).toBe("");
});
