import { Temporal } from "@js-temporal/polyfill";
import type { PriorityInput } from "../db/priorities.ts";
import type { Task } from "../interfaces/plan.ts";
import type { Priorities } from "../interfaces/priorities.ts";
import { cutoff, eventSpan, freeWindows, type Span } from "./schedule-allocation.ts";

const minute = 60_000;

export function dayContext(zone: string, now: number) {
  const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone).toPlainDate();
  const tomorrow = today.add({ days: 1 });
  return {
    zone,
    now,
    day: today.toString(),
    tomorrow: tomorrow.toString(),
    midnight: tomorrow.toZonedDateTime(zone).epochMilliseconds,
    end: tomorrow.add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds,
  };
}
export type DayContext = ReturnType<typeof dayContext>;

export function estimate({ item, history }: PriorityInput) {
  return history && history.minutes > (item.durationMinutes ?? 0)
    ? history.minutes
    : item.durationMinutes;
}

export function waitingOn(item: Task, ctx: DayContext) {
  if (item.kind === "task") return !item.completed;
  if (item.status === "cancelled") return true;
  const s = item.schedule;
  if (!s) return cutoff(item.due, ctx.zone) > ctx.now;
  if (s.type === "day")
    return s.endDateExclusive ? s.endDateExclusive > ctx.day : s.date >= ctx.day;
  return Date.parse(s.end) > ctx.now;
}

type Occupied = Span & { item: Task };
export function availability(inputs: PriorityInput[], ctx: DayContext) {
  const { now, zone, end, midnight } = ctx;
  const busy: Occupied[] = [];
  let nextChange = midnight;
  const observe = (time: number) => {
    if (time > now) nextChange = Math.min(nextChange, time);
  };
  for (const { item, prerequisites } of inputs) {
    if (item.status !== "planned") continue;
    for (const p of prerequisites) {
      if (p.kind === "event" && !p.completed) {
        const s = p.schedule;
        if (s && s.type !== "day") observe(Date.parse(s.end));
        else if (!s) observe(cutoff(p.due, zone));
      }
    }
    const s = item.schedule;
    if (s && s.type !== "day") {
      observe(Date.parse(s.start));
      observe(Date.parse(s.end));
    }
    const span = eventSpan(item, zone);
    if (span && item.meeting?.busy !== false && span.end > now && span.start < end) {
      busy.push({ ...span, item });
    }
    for (const block of item.workSessions ?? []) {
      const start = Date.parse(block.start),
        stop = Date.parse(block.end);
      observe(start);
      observe(stop);
      if (stop > now && start < end) busy.push({ start, end: stop, item });
    }
  }
  busy.sort((a, b) => a.start - b.start || a.end - b.end);
  let commitment: Priorities["commitment"] = null;
  // Merge overlapping appointments before projecting the next opening. Work
  // sessions reserve time for their own task, so they don't put the user away.
  let opening = now;
  for (const { item, start, end: stop } of busy) {
    if (item.kind !== "event") continue;
    if (!commitment && start < midnight) {
      commitment = {
        id: item.id,
        title: item.title,
        start: new Date(start).toISOString(),
        end: new Date(stop).toISOString(),
      };
    }
    if (start <= opening) opening = Math.max(opening, stop);
  }
  const next = busy.find((s) => s.start >= opening);
  const gap = next ? (next.start - opening) / minute : Infinity;
  const free = freeWindows([{ start: now, end }], busy, now, end);
  let minutes = 0;
  const windows = free.map((slot) => {
    const before = minutes;
    minutes += (slot.end - slot.start) / minute;
    return { ...slot, before };
  });
  // Total available minutes are an upper bound. An empty calendar isn't
  // evidence of working hours, and we never schedule into it on a read.
  const capacity = (until: number) => {
    let low = 0,
      high = windows.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (windows[mid].end <= until) low = mid + 1;
      else high = mid;
    }
    const w = windows[low];
    return w ? w.before + Math.max(0, until - w.start) / minute : minutes;
  };
  function nextOpenSlot(duration: number, until: number) {
    return windows.find(
      (w) =>
        w.start > opening &&
        w.start < midnight &&
        w.start + duration * minute <= Math.min(w.end, until),
    )?.start;
  }
  return {
    commitment,
    opening,
    gap,
    next,
    capacity,
    observe,
    nextOpenSlot,
    nextChange: () => nextChange,
  };
}

type Deadline = { by: number; target: Task; kind: "due" | "start" | "window" };
type Budget = { spare: number; target: Task };
export type Pressure = Deadline & {
  slack: number;
  uncertain: boolean;
  conflict?: number;
  earlier?: Budget;
};

// Visit unfinished ancestors of each cutoff in earliest-deadline order.
// Shared prerequisites are charged once even in diamonds. An early deadline
// reserves capacity for later ones, including independent work due the same day.
// An outline parent represents its children, not extra minutes of work.
export function deadlinePressure(
  inputs: PriorityInput[],
  ctx: DayContext,
  calendar: ReturnType<typeof availability>,
) {
  const index = new Map<string, PriorityInput>();
  const parents = new Map<string, string[]>();
  const targets: Deadline[] = [];
  const stranded = new Set<string>();
  const dependents = new Map<string, string[]>();
  const due = new Map<string, number>();
  function addParent(id: string, parent: string) {
    const list = parents.get(id);
    if (list) list.push(parent);
    else parents.set(id, [parent]);
    const downstream = dependents.get(parent);
    if (downstream) downstream.push(id);
    else dependents.set(parent, [id]);
  }
  for (const input of inputs) {
    const { item, prerequisites } = input;
    if (item.status !== "planned") continue;
    index.set(item.id, input);
    // A cancelled prerequisite doesn't count as complete and its dependent
    // can't reserve every free minute while it waits for a user decision.
    if (prerequisites.some((p) => p.status === "cancelled")) stranded.add(item.id);
    for (const p of prerequisites)
      if (p.status === "planned" && p.kind === "task") addParent(item.id, p.id);
    if (item.parentId) addParent(item.parentId, item.id);
    const deadline =
      item.due?.type === "day" && item.due.date === ctx.day
        ? ctx.midnight
        : item.due?.type === "day" && item.due.date === ctx.tomorrow
          ? ctx.end
          : cutoff(item.due, ctx.zone);
    due.set(item.id, deadline);
    calendar.observe(deadline);
    let by = deadline,
      kind: Deadline["kind"] = "due";
    if (item.schedule?.type === "window" && Date.parse(item.schedule.end) < by) {
      by = Date.parse(item.schedule.end);
      kind = "window";
    }
    const fixed = eventSpan(item, ctx.zone);
    const start = Math.min(
      fixed?.start ?? Infinity,
      ...(item.workSessions ?? []).map((s) => Date.parse(s.start)).filter((n) => n > ctx.now),
    );
    // A planned session creates a cutoff for prerequisites AND may leave
    // part of the task unbooked before its own deadline.
    if (start > ctx.now && start <= ctx.end && start < by) {
      targets.push({ by: start, target: item, kind: "start" });
    }
    if (by > ctx.now && by <= ctx.end && (!fixed || fixed.end <= ctx.now)) {
      targets.push({ by, target: item, kind });
    }
  }
  for (const id of stranded) {
    for (const child of dependents.get(id) ?? []) stranded.add(child);
  }
  targets.sort((a, b) => a.by - b.by || a.target.id.localeCompare(b.target.id));
  const pressure = new Map<string, Pressure>();
  const unbooked = new Map<string, number>();
  const seen = new Set<string>();
  let group: (Pressure & { required: number })[] = [];
  let limit: Budget | undefined;
  let reserved = 0;
  function finishGroup() {
    if (!group.length) return;
    const room = Math.max(0, calendar.capacity(group[0].by) - reserved);
    const possible = group.filter((info) => info.required <= room);
    const required = possible.reduce((sum, info) => sum + info.required, 0);
    const uncertain = possible.some((info) => info.uncertain);
    const spare = Math.max(0, room - required);
    // Don't let a 90-minute task due in 30 minutes consume the only slot
    // for a second task that is still achievable. A same-time conflict among
    // individually viable tasks is a choice, not an arbitrary UUID tiebreak.
    for (const info of group) {
      if (info.required > room) {
        info.slack = room - info.required;
      } else {
        info.slack = spare;
        info.uncertain = uncertain;
        if (required > room) info.conflict = required - room;
      }
    }
    if (possible.length && (!limit || spare < limit.spare)) {
      limit = { spare, target: possible[0].target };
    }
    reserved += Math.min(required, room);
    group = [];
  }
  for (const constraint of targets) {
    const { target, by, kind } = constraint;
    if (stranded.has(target.id) || seen.has(target.id)) continue;
    if (group.length && group[0].by !== by) finishGroup();
    const pending = kind === "start" ? [...(parents.get(target.id) ?? [])] : [target.id];
    const members: string[] = [];
    let known = 0,
      uncertain = false;
    for (const id of pending) {
      if (seen.has(id)) continue;
      seen.add(id);
      const input = index.get(id);
      if (!input) {
        uncertain = true;
        continue;
      }
      for (const parent of parents.get(id) ?? []) pending.push(parent);
      if (input.openChildren || input.item.kind === "event") continue;
      const duration = estimate(input);
      if (duration === null) uncertain = true;
      // Fixed work is already subtracted from calendar capacity.
      const sessions = input.item.workSessions ?? [];
      const booked = sessions.reduce(
        (n, s) =>
          n +
          Math.max(0, Math.min(by, Date.parse(s.end)) - Math.max(ctx.now, Date.parse(s.start))) /
            minute,
        0,
      );
      const missing = Math.max(0, (duration ?? 0) - booked);
      if (sessions.length && duration !== null) unbooked.set(id, missing);
      if (duration !== null && !missing) continue;
      known += missing;
      members.push(id);
    }
    if (!members.length) continue;
    const info = { ...constraint, required: known, slack: 0, uncertain, earlier: limit };
    for (const id of members) pressure.set(id, info);
    group.push(info);
  }
  finishGroup();
  return { pressure, due, limit, parents, index, stranded, unbooked };
}
