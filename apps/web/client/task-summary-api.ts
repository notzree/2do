import { plannerGoalsQuery } from "./planner-goal-query.ts";
import { capturePollInterval, captureResumeLabel } from "./task-polling.ts";
import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import type { Task } from "@2do/api/plan";
import { activePlanRevision, refreshObservedPlan } from "./planner-cache.ts";
import { summaryBatchSize, taskSummaries, type TaskSummary } from "@2do/api/task-summaries";
import { dayKey, monthDays, offsetDay, onDay, scheduleStart, type WeekStart } from "./calendar.ts";
import { matchingTasks, notebookTaskGroup, type SubtypeFilter } from "./planner-task-filter.ts";
import { api, pageQuery } from "./query.ts";

export const summariesKey = ["planner", "summaries"] as const;

function summaryQuery(ids: string[]) {
  return queryOptions({
    queryKey: [...summariesKey, ids],
    queryFn: async ({ signal, client }) => {
      const {data} = await api.POST("/api/tasks/summaries", {body: {ids}, signal});
      const rows = taskSummaries.parse(data);
      const revision = activePlanRevision(client);
      if (rows.some(row => (row.revision ?? 0) > revision))
        await refreshObservedPlan(client);
      return rows;
    },
    refetchInterval: (q) =>
      capturePollInterval(q.state.data, q.state.status === "error"),
  });
}

type TaskHintOptions = {
  days: Date[];
  tasks: Task[];
  includeUnscheduled: boolean;
  waitForPlan?: boolean;
  filter: SubtypeFilter;
  calendar?: { date: Date; weekStart: WeekStart };
};

function summaryIds(options: TaskHintOptions, groups: ReturnType<typeof notebookTaskGroup>[], references: string[]) {
  const { calendar, days, tasks, filter, includeUnscheduled } = options;
  if (calendar) {
    if (!filter.ids.some(id => !id.startsWith("#") && !id.startsWith("goal:"))) return [];
    const cells = monthDays(calendar.date, calendar.weekStart);
    const upcoming = offsetDay(calendar.date, 1);
    return tasks.filter(task => cells.some(day => onDay(task, day)) ||
      (task.status === "planned" && task.schedule && scheduleStart(task.schedule) >= upcoming)).map(task => task.id).sort();
  }
  const ids = new Set(references);
  if (filter.ids.length) {
    for (const group of groups) for (const task of [...group.rows, ...group.carried]) ids.add(task.id);
  } else {
    for (const task of tasks) if (days.some(day => onDay(task, day))) ids.add(task.id);
  }
  if (includeUnscheduled) for (const task of tasks)
    if (!task.schedule && !task.currentDay && !task.workSessions?.length) ids.add(task.id);
  return [...ids].sort();
}

export function usePlannerTaskHints(options: TaskHintOptions) {
  const { days, tasks, filter } = options;
  const pages = useQueries({ queries: days.map(day => pageQuery(dayKey(day))) });
  const notebook = filter.ids.length ? days.map((day, i) => notebookTaskGroup(tasks, day, pages[i].data?.doc)) : [];
  const references = pages.map(page => page.data?.doc.content.flatMap(node => node.type === "taskRef" ? [node.attrs.id] : []) ?? []);
  const batches = weekSummaryIds(options, notebook, references);
  const loadingPages = !!options.waitForPlan || pages.some(page => page.isPending);
  const queries = useQueries({ queries: loadingPages ? [] : batches.flatMap(summaryBatches) });
  const summaries = new Map(
    queries.flatMap(({ data }) => (data ?? []).map((s) => [s.id, s] as const)),
  );
  const byGoal = filter.ids.some(id => id.startsWith("goal:"));
  const goals = useQuery({ ...plannerGoalsQuery, enabled: byGoal });
  const links = byGoal ? new Map(goals.data?.map(g => [g.id, new Set(g.links.map(l => l.taskId))])) : undefined;
  const visible = matchingTasks(tasks, summaries, filter, links);
  const matches = new Set(visible.map(task => task.id));
  const groups = notebook.map(group => ({
    day: group.day, rows: group.rows.filter(task => matches.has(task.id)), carried: group.carried.filter(task => matches.has(task.id)),
  })).filter(group => group.rows.length || group.carried.length);
  const placed = new Set(groups.flatMap(group => [...group.rows, ...group.carried].map(task => task.id)));
  const loose = visible.filter(task => !task.schedule && !task.currentDay && !task.workSessions?.length && !placed.has(task.id));
  const failed = queries.filter(query => query.isError);
  const loading = loadingPages || (byGoal && goals.isPending) || queries.some(query => query.isPending);
  const status = hintStatus([...summaries.values()], failed.length > 0, loading);
  const failedPages = pages.filter(page => page.isError);
  return {
    summaries, status, failed, visible, groups, loose, commentTaskIds: batches.flat(),
    loading, loadingPages,
    filterError: failedPages[0]?.error?.message ?? failed[0]?.error?.message ?? (byGoal ? goals.error?.message : undefined),
    retry: () => Promise.all([...failedPages, ...failed, ...(byGoal && goals.isError ? [goals] : [])].map(query => query.refetch())),
  };
}

// Keep the query keys of retained weeks stable when another week scrolls in.
// Multi-day items can appear in several weeks but need only one summary.
export function weekSummaryIds(options: TaskHintOptions, groups: ReturnType<typeof notebookTaskGroup>[], references: string[][]) {
  if (options.days.length <= 7) return [summaryIds(options, groups, references.flat())];
  const batches: string[][] = [];
  const seen = new Set<string>();
  for (let start = 0; start < options.days.length; start += 7) {
    const end = start + 7;
    const week = { ...options, days: options.days.slice(start, end), includeUnscheduled: start === 0 && options.includeUnscheduled };
    const ids = summaryIds(week, groups.slice(start, end), references.slice(start, end).flat())
      .filter(id => !seen.has(id));
    for (const id of ids) seen.add(id);
    if (ids.length) batches.push(ids);
  }
  return batches;
}

function hintStatus(summaries: TaskSummary[], unavailable: boolean, loading: boolean) {
  if (unavailable) return "Hints unavailable";
  const pending = summaries.filter(summary => summary.classification === "pending" && !summary.classificationResumeAt).length;
  if (pending) return `Classifying ${pending} ${pending === 1 ? "task" : "tasks"}`;
  const resume = summaries.find(summary => summary.classificationResumeAt)?.classificationResumeAt;
  if (resume) return captureResumeLabel(resume);
  if (summaries.some(summary => summary.classification === "failed")) return "Classification failed";
  return loading ? "Checking hints" : undefined;
}

function summaryBatches(ids: string[]) {
  const batches = [];
  for (let i = 0; i < ids.length; i += summaryBatchSize)
    batches.push(summaryQuery(ids.slice(i, i + summaryBatchSize)));
  return batches;
}

export function useInspectorPrompts(taskId: string) {
  return useQuery(summaryQuery([taskId])).data?.[0]?.prompts ?? [];
}
