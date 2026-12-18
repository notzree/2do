import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type { Task } from "@2do/api/plan";
import type { ReminderRule } from "@2do/api/reminders";
import type { ReminderIndicator } from "@2do/api/planning";
import { api, planKey } from "./query.ts";

export function shortTime(at: string | number) {
  return new Date(at).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

export function leadLabel(minutes: number) {
  if (minutes % 1440 === 0) return minutes / 1440 + (minutes === 1440 ? " day" : " days");
  if (minutes % 60 === 0) return minutes / 60 + (minutes === 60 ? " hour" : " hours");
  return minutes + " min";
}

export function describeReminder(r: NonNullable<Task["reminder"]>) {
  if (r.anchor === "at") return shortTime(r.at);
  const label = r.anchor === "due" ? "deadline" : "start";
  return r.minutes ? leadLabel(r.minutes) + " before " + label : "At " + label;
}

export function ruleReminder(rule: ReminderRule) {
  const trigger = rule.trigger;
  if (trigger.kind === "at") return { anchor: "at" as const, at: trigger.at };
  if (trigger.kind === "before") return { anchor: trigger.anchor, minutes: trigger.minutes };
}

export function groupReminders(rules: readonly ReminderRule[]) {
  const groups = new Map<string, ReminderRule[]>();
  for (const rule of rules) {
    if (!rule.taskId) continue;
    const group = groups.get(rule.taskId) ?? [];
    group.push(rule);
    groups.set(rule.taskId, group);
  }
  for (const group of groups.values()) {
    group.sort((a, b) =>
      Number(b.enabled) - Number(a.enabled) ||
      (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity) ||
      Number(!!b.managed) - Number(!!a.managed));
  }
  return groups;
}

export function reminderIndicators(groups: ReadonlyMap<string, ReminderRule[]>) {
  const indicators = new Map<string, ReminderIndicator>();
  for (const [taskId, rules] of groups) {
    const rule = rules.find(r => r.enabled && (r.managed || r.nextAt !== null || r.deliveryNote));
    if (!rule) continue;
    const reminder = ruleReminder(rule);
    if (reminder) indicators.set(taskId, {
      taskId, reminder, nextAt: rule.nextAt, deliveryNote: rule.deliveryNote,
    });
  }
  return indicators;
}

export function reminderStatus(task: Task, indicator?: ReminderIndicator) {
  const alert = indicator?.reminder ?? task.reminder;
  const label = alert ? describeReminder(alert) : "";
  const active = !!alert && indicator?.nextAt !== null;
  if (indicator?.deliveryNote === "Paused" || (!indicator && task.reminder === null))
    return { active: false, muted: true, label: "Muted", next: indicator?.deliveryNote || "Muted" };
  if (!indicator) return { active, muted: false, label, next: label };
  const next = indicator.deliveryNote ?? (indicator.nextAt === null ? "No upcoming alert" : shortTime(indicator.nextAt));
  return { active, muted: false, label, next };
}

const remindersKey = ["planner", "reminders"] as const;

export function notificationQuery(taskId?: string) {
  return queryOptions({
    queryKey: taskId ? [...remindersKey, "item", taskId] as const : remindersKey,
    queryFn: async ({ signal }) => taskId
      ? (await api.GET("/api/tasks/{id}/reminders", { params: { path: { id: taskId } }, signal })).data!
      : (await api.GET("/api/reminders", { signal })).data!,
  });
}

// A separate alert can change without incrementing the plan revision. Refresh
// the indicators in any active Week windows as well as the notification editor.
export function refreshReminderQueries(client: QueryClient, taskChanged = false) {
  return Promise.all([
    client.invalidateQueries({ queryKey: remindersKey }),
    client.invalidateQueries({ queryKey: taskChanged ? planKey : [...planKey, "window"] }),
  ]);
}
