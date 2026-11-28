import type { Task } from "@2do/api/plan";
import type { TaskSummary } from "@2do/api/task-summaries";
import type { NotebookDoc } from "@2do/api/notebook";
import { dayKey, isCarryoverShadow } from "./calendar.ts";
import { notebookDayTasks } from "./notebook-day-tasks.ts";

export type SubtypeFilter = { ids: string[]; match: "all" | "any" };
export const noSubtypeFilter: SubtypeFilter = { ids: [], match: "all" };

export function readSubtypeFilter(params: URLSearchParams): SubtypeFilter {
  const ids = [...new Set(params.getAll("type").filter(Boolean))];
  return { ids, match: params.get("match") === "any" ? "any" : "all" };
}

export function withSubtypeFilter(href: string, filter: SubtypeFilter) {
  const url = new URL(href, "https://planner.local");
  url.searchParams.delete("type");
  url.searchParams.delete("match");
  for (const id of filter.ids) url.searchParams.append("type", id);
  if (filter.ids.length && filter.match === "any") url.searchParams.set("match", "any");
  return url.pathname + url.search + url.hash;
}

export function matchingTasks(tasks: Task[], summaries: ReadonlyMap<string, TaskSummary>, filter: SubtypeFilter) {
  if (!filter.ids.length) return tasks;
  return tasks.filter(task => {
    const types = summaries.get(task.id)?.types;
    if (!types?.length) return false;
    const hasType = (id: string) => types.some(type => type.typeId === id);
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
