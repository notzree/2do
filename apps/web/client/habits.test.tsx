import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it } from "vite-plus/test";
import { type Habit, type HabitOccurrence, type HabitPreview } from "@2do/api/planning";
import { Habits } from "./habits.tsx";
import {
  chooseDays,
  firstOccurrence,
  habitHistory,
  HabitPreviewRequest,
  scheduleLabel,
  selectedDays,
  shiftDay,
  summaryLabel,
} from "./habit-model.ts";

const today = "2027-03-15";
const timeZone = "America/Toronto";
const dates = Array.from({ length: 28 }, (_, i) => shiftDay(today, i - 27));
const occurrence = (day: string, status: HabitOccurrence["status"]): HabitOccurrence => ({
  id: crypto.randomUUID(),
  revision: 1,
  day,
  scheduledDay: day,
  status,
});
const routine: Habit = {
  id: crypto.randomUUID(),
  title: "Practice LeetCode",
  recurrence: { frequency: "daily", interval: 1, timeZone },
  firstDay: "2027-03-12",
  stoppedOn: null,
  durationMinutes: 30,
  nextDay: "2027-03-16",
  occurrences: [
    occurrence("2027-03-12", "cancelled"),
    occurrence("2027-03-13", "completed"),
    occurrence("2027-03-14", "planned"),
    occurrence(today, "planned"),
  ],
  completed: 1,
  skipped: 1,
  unlogged: 1,
};
function render(habits: Habit[]) {
  const client = new QueryClient();
  client.setQueryData(["planner", "habits", today], {
    pageParams: [undefined],
    pages: [{ habits, through: today, from: dates[0], revision: 8, nextCursor: null }],
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Habits today={today} timeZone={timeZone} inspect={() => {}} />
    </QueryClientProvider>,
  );
}
it("lets a user review a habit in words or choose a manual schedule from the empty view", () => {
  const markup = render([]);
  expect(markup).toContain('aria-label="Describe a habit"');
  expect(markup).toContain("New habit");
  expect(markup).toContain("Each repeat appears as a task in your week.");
});
it("exposes accessible completion, skip, undo and source history actions", () => {
  const markup = render([routine]);
  expect(markup).toContain("0 of 1 done");
  expect(markup).toContain('aria-label="Mark Practice LeetCode');
  expect(markup).toContain('aria-label="Skip Practice LeetCode');
  expect(markup).toContain("Practice LeetCode history, 1 done · 1 skipped · 1 unlogged");
  const skipped = render([{ ...routine, occurrences: [occurrence(today, "cancelled")] }]);
  expect(skipped).toContain('aria-label="Reopen Practice LeetCode');
  expect(skipped).not.toContain('aria-label="Skip Practice LeetCode');
});
it("does not mark open, moved or unscheduled days as failures", () => {
  expect(
    habitHistory(routine, dates, today)
      .slice(-5)
      .map((d) => d.state),
  ).toEqual(["none", "skipped", "done", "unlogged", "open"]);
  const moved = {
    ...routine,
    occurrences: [{ ...occurrence(today, "planned"), scheduledDay: "2027-03-18" }],
  };
  expect(render([moved])).toContain("No habits scheduled for today.");
  expect(summaryLabel({ ...routine, completed: 0, skipped: 0, unlogged: 0 })).toBe(
    "No check-ins yet",
  );
});
it("aligns selected weekdays, preserves multiweek intervals and does not default a cleared selection", () => {
  const rule = chooseDays(routine.recurrence, [5, 1, 3]);
  expect(scheduleLabel(rule)).toBe("Mon, Wed, Fri");
  expect(firstOccurrence({ title: "Gym", recurrence: rule, start: "2027-03-13" })).toBe(today);
  expect(firstOccurrence({ title: "Gym", recurrence: rule, start: today })).toBe(today);
  const fortnight = chooseDays({ ...rule, interval: 2 }, [1, 3]);
  expect(scheduleLabel(fortnight)).toBe("Every 2 weeks · Mon, Wed");
  expect(selectedDays({ ...fortnight, weekdays: undefined }, today)).toEqual([1]);
  expect(
    firstOccurrence({ title: "Gym", recurrence: chooseDays(rule, []), start: today }),
  ).toBeNull();
  expect(shiftDay("2027-03-13", 2)).toBe(today);
});

it("ignores old preview replies after a correction, manual schedule or unmount", async () => {
  const request = new HabitPreviewRequest();
  const load = Promise.withResolvers<HabitPreview>();
  const response: HabitPreview = {
    source: "detected",
    draft: { title: "Gym", start: today, recurrence: routine.recurrence },
  };
  let oldSignal: AbortSignal | undefined;
  const old = request.run((signal) => {
    oldSignal = signal;
    return load.promise;
  });
  const latest = request.run(async () => response);
  expect(oldSignal?.aborted).toBe(true);
  expect(await latest).toEqual(response);
  load.resolve({ ...response, draft: { ...response.draft, title: "Old name" } });
  expect(await old).toBeUndefined();
  const failed = Promise.withResolvers<HabitPreview>();
  const cancelled = request.run(() => failed.promise);
  request.cancel();
  failed.reject(new Error("Late failure"));
  expect(await cancelled).toBeUndefined();
  await expect(
    request.run(async () => {
      throw new Error("Current failure");
    }),
  ).rejects.toThrow("Current failure");
});
