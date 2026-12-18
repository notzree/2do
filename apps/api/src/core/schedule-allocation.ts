import { Temporal } from "@js-temporal/polyfill";
import type { Plan, Task } from "../interfaces/plan.ts";
import type { PlanRequest, ScheduleProposal } from "../interfaces/planning.ts";
export type Span = { start: number; end: number; owner?: string };
const minute = 60_000;
function midnight(day: string, zone: string) {
  return Temporal.PlainDate.from(day).toZonedDateTime(zone).epochMilliseconds;
}
export function eventSpan(task: Task, zone: string): Span | undefined {
  if (task.status === "cancelled") return;
  const s = task.schedule;
  if (s?.type === "fixed") return { start: Date.parse(s.start), end: Date.parse(s.end) };
  if (s?.type === "day" && task.kind === "event")
    return {
      start: midnight(s.date, zone),
      end: midnight(
        s.endDateExclusive ?? Temporal.PlainDate.from(s.date).add({ days: 1 }).toString(),
        zone,
      ),
    };
}
export function cutoff(due: Task["due"], zone: string) {
  if (due?.type === "time") return Date.parse(due.at);
  return due
    ? Temporal.PlainDate.from(due.date).add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds
    : Infinity;
}
export function freeWindows(hours: Span[], busy: Span[], earliest: number, latest: number) {
  const free: Span[] = [];
  for (const day of hours) {
    let start = Math.max(day.start, earliest);
    const end = Math.min(day.end, latest);
    for (const block of busy) {
      if (block.end <= start) continue;
      if (block.start >= end) break;
      if (start >= end) break;
      if (block.start > start) free.push({ start, end: Math.min(block.start, end) });
      start = Math.max(start, block.end);
    }
    if (start < end) free.push({ start, end });
  }
  return free;
}
export function proposeSchedule(
  plan: Plan,
  request: PlanRequest,
  now = Date.now(),
): ScheduleProposal {
  const { date, days, timeZone, startHour, endHour } = request;
  const first = Temporal.PlainDate.from(date);
  const hours = Array.from({ length: days }, (_, i) => {
    const d = first.add({ days: i });
    return {
      start: d.toZonedDateTime({ timeZone, plainTime: { hour: startHour } }).epochMilliseconds,
      end:
        endHour === 24
          ? d.add({ days: 1 }).toZonedDateTime(timeZone).epochMilliseconds
          : d.toZonedDateTime({ timeZone, plainTime: { hour: endHour } }).epochMilliseconds,
    };
  });
  const start = hours[0].start,
    end = hours[hours.length - 1].end;
  const byId = new Map(plan.tasks.map((t) => [t.id, t]));
  const parents = new Map<string, string[]>(),
    children = new Map<string, string[]>();
  for (const edge of plan.edges) {
    parents.set(edge.to, [...(parents.get(edge.to) ?? []), edge.from]);
    children.set(edge.from, [...(children.get(edge.from) ?? []), edge.to]);
  }
  const last = first.add({ days: days - 1 }).toString();
  const selected = new Set(
    request.taskIds ??
      plan.tasks
        .filter(
          (t) =>
            t.kind === "task" &&
            t.status === "planned" &&
            ((t.currentDay && t.currentDay >= date && t.currentDay <= last) ||
              (t.due &&
                cutoff(t.due, timeZone) <= hours[hours.length - 1].end + 24 * 60 * minute) ||
              (t.schedule?.type === "window" &&
                Date.parse(t.schedule.start) < end &&
                Date.parse(t.schedule.end) > start) ||
              t.workSessions?.some((b) => Date.parse(b.start) < end && Date.parse(b.end) > start)),
        )
        .map((t) => t.id),
  );
  // Include prerequisites outside the chosen day, propagating downstream latest finishes backwards.
  const latest = new Map<string, number>();
  for (const t of [...plan.tasks].reverse()) {
    if (!selected.has(t.id) || t.status !== "planned") continue;
    const deadline = Math.min(
      latest.get(t.id) ?? Infinity,
      cutoff(t.due, timeZone),
      t.schedule?.type === "window" ? Date.parse(t.schedule.end) : Infinity,
    );
    latest.set(t.id, deadline);
    for (const p of parents.get(t.id) ?? []) {
      selected.add(p);
      latest.set(
        p,
        Math.min(
          latest.get(p) ?? Infinity,
          eventSpan(t, timeZone)?.start ?? deadline - (t.durationMinutes ?? 30) * minute,
        ),
      );
    }
  }
  const busy: Span[] = [],
    finished = new Map<string, number>();
  const remaining = new Map<string, Task>();
  for (const t of plan.tasks) {
    if (t.status === "cancelled") continue;
    const span = eventSpan(t, timeZone);
    if (span && t.meeting?.busy !== false && (t.status === "planned" || t.kind === "event"))
      busy.push({ ...span, owner: t.id });
    for (const b of t.workSessions ?? []) {
      const s = { start: Date.parse(b.start), end: Date.parse(b.end) };
      if (
        t.status === "planned" &&
        (b.pinned || !selected.has(t.id) || s.start < now || s.end <= start || s.start >= end)
      )
        busy.push({ ...s, owner: t.id });
    }
    if (t.completed) finished.set(t.id, 0);
    else if (span) finished.set(t.id, span.end);
    else if (t.kind === "event" && t.due) finished.set(t.id, cutoff(t.due, timeZone));
    else if (t.kind === "task" && selected.has(t.id)) remaining.set(t.id, t);
  }
  const items: ScheduleProposal["items"] = [];
  while (remaining.size) {
    const ready = [...remaining.values()].filter((t) =>
      (parents.get(t.id) ?? []).every((id) => !remaining.has(id)),
    );
    ready.sort(
      (a, b) =>
        (latest.get(a.id) ?? Infinity) - (latest.get(b.id) ?? Infinity) || a.id.localeCompare(b.id),
    );
    const task = ready[0];
    if (!task) break;
    remaining.delete(task.id);
    const blockers = parents.get(task.id) ?? [];
    const blocked = blockers.find((id) => !finished.has(id));
    const sessions = (task.workSessions ?? []).filter(
      (b) =>
        b.pinned ||
        Date.parse(b.start) < now ||
        Date.parse(b.end) <= start ||
        Date.parse(b.start) >= end,
    );
    let missing = Math.max(
      0,
      (task.durationMinutes ?? 30) -
        sessions.reduce((n, b) => n + (Date.parse(b.end) - Date.parse(b.start)) / minute, 0),
    );
    const earliest = Math.max(
      Math.ceil(now / minute) * minute,
      start,
      task.currentDay ? midnight(task.currentDay, timeZone) : 0,
      task.schedule?.type === "window" ? Date.parse(task.schedule.start) : 0,
      ...blockers.map((id) => finished.get(id) ?? 0),
    );
    const deadline = Math.min(
      cutoff(task.due, timeZone),
      task.schedule?.type === "window" ? Date.parse(task.schedule.end) : Infinity,
      ...(children.get(task.id) ?? []).map(
        (id) => eventSpan(byId.get(id)!, timeZone)?.start ?? Infinity,
      ),
    );
    const invalidPin = sessions.some(
      (s) =>
        s.pinned &&
        Date.parse(s.end) > now &&
        (Date.parse(s.end) > deadline ||
          blockers.some((id) => (finished.get(id) ?? 0) > Date.parse(s.start)) ||
          busy.some(
            (b) =>
              b.owner !== task.id && b.start < Date.parse(s.end) && b.end > Date.parse(s.start),
          )),
    );
    if (!blocked && !invalidPin) {
      // Retain valid accepted blocks first. A changed meeting only displaces
      // the work it overlaps unless a prerequisite or deadline also changes.
      for (const saved of task.workSessions ?? []) {
        if (sessions.includes(saved)) continue;
        const a = Date.parse(saved.start),
          b = Date.parse(saved.end),
          minutes = (b - a) / minute;
        if (
          a >= earliest &&
          b <= Math.min(deadline, latest.get(task.id) ?? Infinity) &&
          minutes <= missing &&
          hours.some((h) => a >= h.start && b <= h.end) &&
          !busy.some((h) => a < h.end && b > h.start)
        ) {
          sessions.push(saved);
          busy.push({ start: a, end: b, owner: task.id });
          missing -= minutes;
        }
      }
      busy.sort((a, b) => a.start - b.start);
      for (const slot of freeWindows(hours, busy, earliest, deadline)) {
        if (missing <= 0) break;
        const n = Math.min(missing, Math.floor((slot.end - slot.start) / minute));
        if (n <= 0 || n < Math.min(request.minMinutes, missing)) continue;
        const stop = slot.start + n * minute;
        sessions.push({
          type: "fixed",
          start: new Date(slot.start).toISOString(),
          end: new Date(stop).toISOString(),
          pinned: false,
        });
        busy.push({ start: slot.start, end: stop });
        missing -= n;
      }
    }
    sessions.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    if (!missing && !blocked && !invalidPin)
      finished.set(task.id, Math.max(earliest, ...sessions.map((s) => Date.parse(s.end))));
    items.push({
      taskId: task.id,
      title: task.title,
      sessions,
      missingMinutes: missing,
      reason: invalidPin
        ? "A pinned session conflicts with a commitment, prerequisite or cutoff"
        : blocked
          ? "Waiting on " + byId.get(blocked)?.title
          : missing
            ? "Insufficient time before the deadline or end of working hours"
            : null,
    });
  }
  return { revision: plan.revision, asOf: new Date(now).toISOString(), request, items };
}
