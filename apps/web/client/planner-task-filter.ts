import { tagKey, type Task } from "@2do/api/plan";
import type { TaskSummary } from "@2do/api/task-summaries";
import type { NotebookDoc } from "@2do/api/notebook";
import { dayKey, isCarryoverShadow } from "./calendar.ts";
import { notebookDayTasks } from "./notebook-day-tasks.ts";

export type SubtypeFilter = { ids: string[]; match: "all" | "any" };
export const noSubtypeFilter: SubtypeFilter = { ids: [], match: "all" };

export function readSubtypeFilter(params: URLSearchParams): SubtypeFilter {
  const ids = [
    ...new Set([
      ...params.getAll("type").filter(Boolean),
      ...params
        .getAll("tag")
        .filter(Boolean)
        .map((tag) => "#" + tag),
      ...params
        .getAll("goal")
        .filter(Boolean)
        .map((id) => "goal:" + id),
    ]),
  ];
  return { ids, match: params.get("match") === "any" ? "any" : "all" };
}

export function withSubtypeFilter(href: string, filter: SubtypeFilter) {
  const url = new URL(href, "https://planner.local");
  url.searchParams.delete("type");
  url.searchParams.delete("match");
  url.searchParams.delete("tag");
  url.searchParams.delete("goal");
  for (const id of filter.ids) {
    if (id.startsWith("#")) url.searchParams.append("tag", id.slice(1));
    else if (id.startsWith("goal:")) url.searchParams.append("goal", id.slice(5));
    else url.searchParams.append("type", id);
  }
  if (filter.ids.length && filter.match === "any") url.searchParams.set("match", "any");
  return url.pathname + url.search + url.hash;
}

export function matchingTasks(
  tasks: Task[],
  summaries: ReadonlyMap<string, TaskSummary>,
  filter: SubtypeFilter,
  goals?: ReadonlyMap<string, Set<string>>,
) {
  if (!filter.ids.length) return tasks;
  return tasks.filter((task) => {
    const types = summaries.get(task.id)?.types;
    const hasType = (id: string) => {
      if (id.startsWith("#"))
        return task.tags?.some((tag) => tagKey(tag) === tagKey(id.slice(1))) ?? false;
      if (id.startsWith("goal:")) return goals?.get(id.slice(5))?.has(task.id) ?? false;
      return types?.some((type) => type.typeId === id) ?? false;
    };
    return filter.match === "all" ? filter.ids.every(hasType) : filter.ids.some(hasType);
  });
}

export function notebookTaskGroup(tasks: Task[], day: Date, doc?: NotebookDoc) {
  const refs = new Set<string>();
  const graphs = new Set<string>();
  for (const node of doc?.content ?? []) {
    if (node.type === "taskRef") refs.add(node.attrs.id);
    if (node.type === "graphRef") graphs.add(node.attrs.id);
  }
  const { scheduled, nested, carried } = notebookDayTasks(tasks, day, refs);
  const date = dayKey(day);
  const rows = new Set([...scheduled, ...Array.from(nested.values()).flat()]);
  const shadows = new Set(carried);
  for (const task of tasks) {
    if (refs.has(task.id) || graphs.has(task.id)) {
      (isCarryoverShadow(task, date) ? shadows : rows).add(task);
    }
  }
  return { day, rows: [...rows], carried: [...shadows] };
}
