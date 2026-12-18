import { expect, it } from "vite-plus/test";
import { task, type Task } from "@2do/api/plan";
import { backlogItems, type TaskView } from "./backlog.ts";
const now = new Date(2026, 11, 17, 12);
function item(title: string, extra: Partial<Task> = {}) {
  return task.parse({
    title,
    id: crypto.randomUUID(),
    kind: "task",
    completed: false,
    status: "planned",
    parentId: null,
    revision: 1,
    schedule: null,
    durationMinutes: null,
    ...extra,
  });
}
it("keeps backlog distinct from readiness, status, event and tag filters", () => {
  const cancelled = item("Skipped", { status: "cancelled" });
  const done = item("Finished", { status: "completed", completed: true });
  const future = item("Later", { schedule: { type: "day", date: "2026-12-20" } });
  const lab = item("Lab", { tags: ["School"], due: { type: "day", date: "2026-12-16" } });
  const stop = item("Prepare slides", { tags: ["School"] });
  const lecture = item("Lecture", {
    kind: "event",
    tags: ["School"],
    schedule: { type: "day", date: "2026-12-17" },
  });
  const personal = item("Rent", { due: { type: "day", date: "2026-12-20" } });
  const plan = {
    revision: 1,
    tasks: [cancelled, done, future, lab, stop, lecture, personal],
    edges: [{ from: stop.id, to: lab.id }],
  };
  const list = (view: TaskView, search = "", tag = "") =>
    backlogItems(plan, view, search, tag, now).work;
  expect(list("Backlog")).toEqual([lab, stop, personal]);
  expect(list("All items", "", "school")).toEqual([lab, stop, lecture]);
  expect(list("Backlog", "#SCHOOL")).toEqual([lab, stop]);
  expect(list("Ready now")).toEqual([stop, personal]);
  expect(list("Blocked")).toEqual([lab]);
  expect(list("Overdue")).toEqual([lab]);
  expect(list("Next 7 days")).toEqual([personal]);
  expect(list("Completed")).toEqual([done]);
  expect(list("Cancelled")).toEqual([cancelled]);
});
