import { tagKey, type Plan, type Task } from "@2do/api/plan";
import { dayKey, offsetDay, prerequisitePending } from "./calendar.ts";

export const taskViews = [
  "Backlog",
  "Ready now",
  "Blocked",
  "Overdue",
  "Next 7 days",
  "All items",
  "Cancelled",
  "Completed",
] as const;
export type TaskView = (typeof taskViews)[number];

function included(
  t: Task,
  view: TaskView,
  blocked: Set<string>,
  now: Date,
  today: string,
  until: string,
) {
  if (view === "All items") return true;
  if (t.kind !== "task") return false;
  if (view === "Cancelled") return t.status === "cancelled";
  if (view === "Completed") return t.completed;
  if (t.status !== "planned") return false;
  if (view === "Backlog") return !t.schedule && !t.currentDay && !t.workSessions?.length;
  if (view === "Blocked") return blocked.has(t.id);
  if (view === "Overdue")
    return t.due?.type === "time" ? Date.parse(t.due.at) < +now : !!t.due && t.due.date < today;
  if (view === "Next 7 days") {
    const due = t.due?.type === "day" ? t.due.date : t.due && dayKey(new Date(t.due.at));
    return !!due && due >= today && due < until;
  }
  if (t.currentDay && (t.recurrence || t.seriesId) && t.currentDay < today) return false;
  return (
    !blocked.has(t.id) &&
    (!t.currentDay || t.currentDay <= today) &&
    (!t.schedule ||
      (t.schedule.type === "day" ? t.schedule.date <= today : Date.parse(t.schedule.start) <= +now))
  );
}

export function backlogItems(
  plan: Plan,
  view: TaskView,
  search: string,
  tag: string,
  now = new Date(),
) {
  const today = dayKey(now),
    until = dayKey(offsetDay(now, 7));
  const byId = new Map(plan.tasks.map((t) => [t.id, t]));
  const blocked = new Set<string>();
  for (const edge of plan.edges) {
    const task = byId.get(edge.from);
    if (task && prerequisitePending(task, now)) blocked.add(edge.to);
  }
  const lookup = tagKey(search);
  const matches = (label: string) => tagKey(label).includes(lookup);
  const selectedTag = tagKey(tag);
  const tags = new Map<string, string>();
  const work = plan.tasks.filter((t) => {
    for (const label of t.tags ?? []) tags.set(tagKey(label), label);
    if (!included(t, view, blocked, now, today, until)) return false;
    if (tag && !t.tags?.some((label) => tagKey(label) === selectedTag)) return false;
    return !lookup || matches(t.title) || t.tags?.some((label) => matches("#" + label));
  });
  return { work, tags: [...tags.values()].sort((a, b) => a.localeCompare(b)), blocked };
}
