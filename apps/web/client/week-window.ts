import type { PlanWindowQuery } from "@2do/api/planning";
import { dayKey, offsetDay } from "./calendar.ts";

export type Direction = 1 | -1;
const maxWeeks = 3;
export const localDay = (key: string) => new Date(key + "T00:00:00");

export function weekWindow(start: string, attached: string[]) {
  // A date jump or a changed week-start setting starts at exactly one week.
  return attached.includes(start) ? attached : [start];
}

export function adjacentWeek(weeks: string[], direction: Direction) {
  const edge = direction === 1 ? weeks[weeks.length - 1] : weeks[0];
  const next = offsetDay(localDay(edge), direction * 7);
  if (next.getFullYear() < 1000 || offsetDay(next, 7).getFullYear() > 9999) return;
  return dayKey(next);
}

export function extendWeeks(weeks: string[], direction: Direction) {
  const next = adjacentWeek(weeks, direction);
  if (!next) return weeks;
  return direction === 1 ? [...weeks, next].slice(-maxWeeks) : [next, ...weeks].slice(0, maxWeeks);
}

export function daysInWeek(start: string) {
  const day = localDay(start);
  return Array.from({ length: 7 }, (_, i) => offsetDay(day, i));
}

export function windowRange(weeks: string[], timeZone: string): PlanWindowQuery {
  return { from: weeks[0], to: dayKey(offsetDay(localDay(weeks[weeks.length - 1]), 7)), timeZone };
}

export function visibleWeek(weeks: { top: number; start: string }[], viewportHeight: number) {
  const line = Math.min(120, viewportHeight * 0.2);
  return weeks.findLast((week) => week.top <= line)?.start ?? weeks[0]?.start;
}
