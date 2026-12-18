import type { Task } from "@2do/api/plan";
import { noSubtypeFilter } from "./planner-task-filter.ts";
import { weekSummaryIds } from "./task-summary-api.ts";
import { expect, it } from "vite-plus/test";
import { dayKey, weekDays } from "./calendar.ts";
import {
  adjacentWeek,
  daysInWeek,
  extendWeeks,
  localDay,
  visibleWeek,
  weekWindow,
  windowRange,
} from "./week-window.ts";

it.each([0, 1] as const)(
  "keeps only three consecutive weeks and respects weekStart=%s across long scrolls",
  (start) => {
    const date = localDay("2026-12-31");
    const initial = dayKey(weekDays(date, start)[0]);
    let weeks = [initial];
    for (const direction of [1, -1] as const) {
      for (let i = 0; i < 260; i++) {
        const before = new Set(weeks);
        weeks = extendWeeks(weeks, direction);
        expect(weeks.length).toBeLessThanOrEqual(3);
        expect(weeks.filter((w) => !before.has(w))).toHaveLength(1);
        expect(weeks.every((w) => localDay(w).getDay() === start)).toBe(true);
        const dates = weeks.flatMap(daysInWeek).map(dayKey);
        expect(new Set(dates).size).toBe(7 * weeks.length);
        const range = windowRange(weeks, "America/Toronto");
        expect(Date.parse(range.to) - Date.parse(range.from)).toBe(weeks.length * 7 * 86_400_000);
      }
    }
    expect(weeks).toContain(initial);
  },
);

it("doesn't fetch intervening weeks on a jump, and preserves days already in the window", () => {
  const weeks = ["2026-12-21", "2026-12-28", "2027-01-04"];
  expect(weekWindow("2026-12-28", weeks)).toBe(weeks);
  expect(weekWindow("2029-01-01", weeks)).toEqual(["2029-01-01"]);
  expect(weekWindow("2026-12-27", weeks)).toEqual(["2026-12-27"]);
  expect(adjacentWeek(weeks, -1)).toBe("2026-12-14");
  expect(adjacentWeek(weeks, 1)).toBe("2027-01-11");
  expect(extendWeeks(weeks, 1)).toEqual(["2026-12-28", "2027-01-04", "2027-01-11"]);
  expect(extendWeeks(weeks, -1)).toEqual(["2026-12-14", "2026-12-21", "2026-12-28"]);
});

it("tracks the week at the reading line while the top of the planner remains reachable", () => {
  const positions = (first: number, second: number) => [
    { top: first, start: "2026-12-21" },
    { top: second, start: "2026-12-28" },
  ];
  expect(visibleWeek(positions(270, 985), 800)).toBe("2026-12-21");
  expect(visibleWeek(positions(-270, 126), 800)).toBe("2026-12-21");
  expect(visibleWeek(positions(-270, 102), 800)).toBe("2026-12-28");
  expect(visibleWeek(positions(-270, 102), 400)).toBe("2026-12-21");
});

it("retains per-week summary IDs, loading only new references with no duplicate span reads", () => {
  const tasks = [
    {
      id: "lecture",
      schedule: { type: "day", date: "2026-12-27", endDateExclusive: "2026-12-29" },
    },
    { id: "project", schedule: { type: "day", date: "2026-12-31" } },
    { id: "later", schedule: { type: "day", date: "2027-01-14" } },
  ] as Task[];
  const first = daysInWeek("2026-12-21");
  const second = daysInWeek("2026-12-28");
  const options = { days: first, tasks, filter: noSubtypeFilter, includeUnscheduled: false };
  const refs = first.map((_, i) => (i === 2 ? ["elsewhere"] : []));
  const before = weekSummaryIds(options, [], refs);
  const after = weekSummaryIds(
    { ...options, days: [...first, ...second] },
    [],
    [...refs, ["graph"]],
  );
  expect(before).toEqual([["elsewhere", "lecture"]]);
  expect(after).toEqual([...before, ["graph", "project"]]);
});
