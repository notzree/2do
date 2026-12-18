import { Temporal } from "@js-temporal/polyfill";
import type { Task } from "../interfaces/plan.ts";
import type { Priorities } from "../interfaces/priorities.ts";
import type { PriorityInput, PriorityStore } from "../db/priorities.ts";
import { cutoff } from "./schedule-allocation.ts";

function stillWaiting(item: Task, day: string, now: number, zone: string) {
  if (item.kind === "task") return !item.completed;
  if (item.status === "cancelled") return true;
  const s = item.schedule;
  if (!s) return cutoff(item.due, zone) > now;
  if (s.type === "day") return s.endDateExclusive ? s.endDateExclusive > day : s.date >= day;
  return Date.parse(s.end) > now;
}

type Ranked = Priorities["ready"][number] & { rank: number; cutoff: number };

type DayContext = { day: string; now: number; midnight: number; tomorrowEnd: number };

function rankReady(
  { item, unlocks, supports }: PriorityInput,
  { day, now, midnight, tomorrowEnd }: DayContext,
  assigned: Task["currentDay"],
  live: boolean,
  deadline: number,
): [number, string] {
  if (live) return [0, "Scheduled now"];
  if (deadline <= now) return [1, "Overdue"];
  if (deadline <= midnight) return [2, "Due today"];
  if (unlocks) return [3, `Prerequisite for ${unlocks} ${unlocks === 1 ? "task" : "tasks"}`];
  if (
    item.schedule &&
    assigned === day &&
    (item.recurrence || item.seriesId) &&
    !item.recurrence?.afterCompletion
  )
    return [4, "Habit scheduled today"];
  if (deadline <= tomorrowEnd) return [5, "Due tomorrow"];
  if (assigned && assigned < day) return [6, "From " + assigned];
  if (assigned) return [6, item.carriedFrom?.length ? "Carried forward" : "On today’s list"];
  if (supports) return [7, "Supports a goal"];
  return [8, "Ready from backlog"];
}

// Keep the ordering reproducible. Exclusions are hard constraints, not points
// that urgency, a tag, or a model score can outweigh.
export function prioritize(
  inputs: PriorityInput[],
  zone: string,
  now: number,
): Omit<Priorities, "mail"> {
  const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone).toPlainDate();
  const day = today.toString();
  const midnight = today.add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds;
  const tomorrowEnd = today.add({ days: 2 }).toZonedDateTime(zone).epochMilliseconds;
  const ranked: Ranked[] = [];
  const blocked: Priorities["blocked"] = [];
  let commitment: Priorities["commitment"] = null;
  let nextChange = midnight;
  const observe = (value: number) => {
    if (value > now) nextChange = Math.min(nextChange, value);
  };
  for (const { item } of inputs) {
    if (item.status !== "planned") continue;
    const s = item.schedule;
    if (s?.type === "fixed" && Date.parse(s.end) > now && Date.parse(s.start) < midnight) {
      observe(Date.parse(s.start));
      observe(Date.parse(s.end));
      if (
        item.kind === "event" &&
        item.meeting?.busy !== false &&
        (!commitment || Date.parse(s.start) < Date.parse(commitment.start))
      ) {
        commitment = { id: item.id, title: item.title, start: s.start, end: s.end };
      }
    }
  }
  const free = commitment ? (Date.parse(commitment.start) - now) / 60000 : Infinity;
  const context = { day, now, midnight, tomorrowEnd };
  for (const input of inputs) {
    const { item, prerequisites, supports, openChildren } = input;
    if (item.status !== "planned" || item.kind !== "task" || openChildren) continue;
    const { id, title, revision, durationMinutes: minutes, tags = [] } = item;
    const schedule = item.schedule;
    const assigned = schedule?.type === "day" ? schedule.date : item.currentDay;
    if (assigned && assigned > day) continue;
    if ((item.seriesId || item.recurrence) && assigned && assigned < day) continue;
    const sessions = [
      ...(item.workSessions ?? []),
      ...(schedule && schedule.type !== "day" ? [schedule] : []),
    ];
    const live = sessions.some((s) => Date.parse(s.start) <= now && now < Date.parse(s.end));
    for (const s of sessions) {
      observe(Date.parse(s.start));
      observe(Date.parse(s.end));
    }
    if (!live && sessions.some((s) => Date.parse(s.start) > now)) continue;
    const deadline = cutoff(item.due, zone);
    if ((item.recurrence || item.seriesId) && !assigned && deadline > midnight) continue;
    observe(deadline);
    const blocker = prerequisites.find((p) => stillWaiting(p, day, now, zone));
    if (blocker) {
      if (blocker.schedule?.type === "fixed") observe(Date.parse(blocker.schedule.end));
      if (blocked.length < 3) blocked.push({ id, title, blocker: blocker.title });
      continue;
    }
    const fits = minutes !== null && minutes <= free;
    const [rank, reason] = rankReady(input, context, assigned, live, deadline);
    const penalty = !live && free > 0 && free < Infinity && !fits && rank > 2 ? 3 : 0;
    const fit = fits && free < Infinity ? " · Fits before your event" : "";
    ranked.push({
      id,
      title,
      revision,
      minutes,
      tags,
      goal: supports,
      reason: reason + fit,
      rank: rank + penalty - (supports ? 0.5 : 0),
      cutoff: deadline,
    });
  }
  ranked.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.cutoff - b.cutoff ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  );
  const ready = ranked.slice(0, 5).map(({ rank: _rank, cutoff: _cutoff, ...item }) => item);
  return { day, ready, blocked, commitment, nextChange };
}

export class PlannerPriorities {
  constructor(private readonly store: PriorityStore) {}
  read(zone: string, now = Date.now()): Priorities {
    const today = Temporal.Instant.fromEpochMilliseconds(now)
      .toZonedDateTimeISO(zone)
      .toPlainDate();
    const tomorrow = today.add({ days: 1 }).toZonedDateTime(zone).toInstant();
    const inputs = this.store.candidates(today.toString(), tomorrow.toString(), now);
    return { ...prioritize(inputs, zone, now), mail: this.store.mail(now) };
  }
}
