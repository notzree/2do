import { tagKey, type Task } from "../interfaces/plan.ts";
import type { AreaReport } from "../interfaces/planning.ts";
import { reportingDay } from "../interfaces/plugin-reports.ts";
import { scheduleDay } from "./task-days.ts";

type Measured = { day: string; minutes: number; metric: string };
type Entry = AreaReport["records"][number];

export function areaReport(
  items: Iterable<Task>,
  actuals: ReadonlyMap<string, Measured>,
  from: string,
  to: string,
  timeZone: string,
): AreaReport {
  const records: Entry[] = [];
  const skipped = new Set<string>();
  const groups = new Map<string, { label: string; entries: Entry[] }>();
  for (const task of items) {
    if (!task.tags?.length) continue;
    const measured = actuals.get(task.id);
    // Attribute a task once. A late completion doesn't move a scheduled
    // habit out of the week in which it was planned.
    const day =
      measured?.day ??
      scheduleDay(task.schedule, timeZone) ??
      task.currentDay ??
      (task.completedAt ? reportingDay(timeZone, new Date(task.completedAt)) : task.createdDate);
    if (!day || day < from || day >= to) continue;
    const entry: Entry = {
      id: task.id,
      title: task.title,
      day,
      tags: task.tags,
      kind: task.kind,
      status: task.status,
      minutes: measured?.minutes ?? null,
      metric: measured?.metric ?? null,
    };
    if (
      task.kind === "task" &&
      task.status === "cancelled" &&
      task.schedule &&
      (task.seriesId || (task.recurrence && !task.recurrence.afterCompletion))
    )
      skipped.add(task.id);
    records.push(entry);
    for (const label of task.tags) {
      const key = tagKey(label);
      const group = groups.get(key) ?? { label, entries: [] };
      group.entries.push(entry);
      groups.set(key, group);
    }
  }
  records.sort((a, b) => b.day.localeCompare(a.day) || a.title.localeCompare(b.title));
  const areas = [...groups.entries()].map(([key, { label, entries }]) => {
    const tasks = entries.filter((row) => row.kind === "task");
    const measured = entries.filter((row) => row.minutes !== null);
    return {
      label,
      completed: tasks.filter((row) => row.status === "completed").length,
      cancelled: tasks.filter((row) => row.status === "cancelled").length,
      skipped: tasks.filter((row) => skipped.has(row.id)).length,
      planned: tasks.filter((row) => row.status === "planned").length,
      events: entries.length - tasks.length,
      logged: measured.length,
      minutes: measured.length ? Math.round(measured.reduce((n, r) => n + r.minutes!, 0)) : null,
      comparison: compareSessions(key, measured, groups),
    };
  });
  areas.sort(
    (a, b) => b.logged - a.logged || b.completed - a.completed || a.label.localeCompare(b.label),
  );
  return { areas, records };
}

// Compare a subset only with its peers, never with unrelated tasks or
// allocated time. Two observations on each side are the minimum for a mean.
function compareSessions(
  key: string,
  measured: Entry[],
  groups: Map<string, { label: string; entries: Entry[] }>,
) {
  if (measured.length < 2) return null;
  const peers = measured[0].tags
    .map(tagKey)
    .filter(
      (other) =>
        other !== key && measured.every((row) => row.tags.some((label) => tagKey(label) === other)),
    );
  const metric = measured[0].metric;
  if (!metric || measured.some((row) => row.metric !== metric)) return null;
  const average = (rows: Entry[]) => rows.reduce((n, r) => n + r.minutes!, 0) / rows.length;
  for (const other of peers.sort()) {
    const group = groups.get(other)!;
    const rest = group.entries.filter(
      (row) =>
        row.metric === metric &&
        row.minutes !== null &&
        !row.tags.some((label) => tagKey(label) === key),
    );
    if (rest.length < 2 || !average(rest)) continue;
    return {
      peer: group.label,
      samples: measured.length,
      otherSamples: rest.length,
      average: Math.round(average(measured)),
      otherAverage: Math.round(average(rest)),
      percent: Math.round(100 * (average(measured) / average(rest) - 1)),
    };
  }
  return null;
}
