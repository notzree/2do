import type { GoalChange, GoalConfig, GoalType, PlannerGoal } from "@2do/api/goals";
import { reportingDay } from "@2do/api/plugin-reports";
import type { Task } from "@2do/api/plan";

export type TaskLink = PlannerGoal["links"][number];
export type GoalRole = TaskLink["role"];
export type RecordedResult = NonNullable<PlannerGoal["results"]>[number];

const monthDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const fullDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

export function goalDate(day: string, today: string) {
  const date = new Date(day + "T12:00:00");
  return day.slice(0, 4) === today.slice(0, 4) ? monthDay.format(date) : fullDay.format(date);
}

export function goalStatus(goal: PlannerGoal) {
  if (goal.manualAchievement) return "Marked achieved";
  if (goal.links.some(link => link.role === "satisfies" && link.completed)) return "Completed by a linked task";
  if (goal.progress) return goal.progress.label;
  if (goal.subtype) return "Enable the plugin to see progress";
  if (goal.dailyMetric) return "Daily target";
  if (goal.measurement) return "Measured target";
  const last = goal.checkIns.at(-1);
  if (last) return "Last check-in " + goalDate(reportingDay(goal.timeZone, new Date(last.at)), reportingDay(goal.timeZone));
  return "Manual check-ins";
}

export function taskCounts(links: readonly TaskLink[]) {
  const cancelled = links.filter(link => link.status === "cancelled").length;
  const done = links.filter(link => link.completed).length;
  return { done, total: links.length - cancelled, cancelled };
}

// Supporting work and goal completion are separate. A task only establishes
// achievement when the user chose "Completes goal" for that link.
export function goalMeter(goal: PlannerGoal, today = reportingDay(goal.timeZone)) {
  const rule = goal.measurement;
  if (rule) {
    const done = goal.results?.filter(entry => entry.day <= today &&
      (rule.comparison === "atLeast" ? entry.value >= rule.target : entry.value <= rule.target)).length ?? 0;
    return { done, total: rule.samples, unit: rule.samples === 1 ? "result" : "results" };
  }
  const { done, total } = taskCounts(goal.links);
  return total ? { done, total, unit: total === 1 ? "task" : "tasks" } : null;
}

export function availableGoalTasks(tasks: Task[], links: readonly TaskLink[]) {
  const linked = new Set(links.map(link => link.taskId));
  const order = { planned: 0, completed: 1, cancelled: 2 };
  return tasks.filter(task => task.kind === "task" && !linked.has(task.id))
    .sort((a, b) => order[a.status] - order[b.status]);
}

function field(form: FormData, key: string) {
  return String(form.get(key) ?? "").trim();
}

export function goalRuleFields(form: FormData, typeId: string, type?: GoalType) {
  if (typeId === "measurement") {
    const comparison = field(form, "comparison") === "atMost" ? "atMost" as const : "atLeast" as const;
    return { subtype: null, measurement: {
      unit: field(form, "unit"), comparison,
      target: Number(field(form, "target")), samples: Number(field(form, "samples")),
    } };
  }
  if (!typeId) return { subtype: null, measurement: null };
  // A previously saved plugin can be unavailable or still loading. Omitting
  // both fields preserves its original rule during title and date edits.
  if (!type || type.id !== typeId) return {};
  const data: GoalConfig = {};
  for (const f of type.fields) {
    const value = field(form, "field-" + f.key);
    data[f.key] = f.kind === "number" ? Number(value) : value;
  }
  return { measurement: null, subtype: { typeId, version: type.version, data } };
}

export function goalEdit(form: FormData, typeId: string, type?: GoalType, goal?: PlannerGoal) {
  const change: Extract<GoalChange, { action: "edit" }> = {
    action: "edit",
    title: field(form, "title"),
    targetDate: field(form, "targetDate") || null,
    nextCheckIn: field(form, "nextCheckIn") || null,
  };
  if (goal?.dailyMetric) return change;
  return { ...change, ...goalRuleFields(form, typeId, type) };
}
