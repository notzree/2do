import { useState } from "react";
import type { Plan } from "@2do/api/plan";
import {
  dayKey,
  monthDays,
  offsetDay,
  onDay,
  startOfWeek,
  weekDays,
  type View,
  type WeekStart,
} from "./calendar.ts";
import type { SubtypeFilter } from "./planner-task-filter.ts";
import { usePlannerTaskHints } from "./task-summary-api.ts";
import { useCalendarRange, usePlan } from "./use-plan.ts";
import { daysInWeek, weekWindow, windowRange } from "./week-window.ts";

type Period = {
  view: View;
  date: Date;
  focused: boolean;
  weekStart: WeekStart;
  backlogOpen: boolean;
};

// Week/Day always observe the bounded projection. Opening a task, Backlog or
// global search may additionally need a complete graph; loading it must not
// replace a mounted editor with a loading screen or change its selection.
export function useWorkspacePlan(
  { view, date, focused, weekStart, backlogOpen }: Period,
  visible: boolean,
  catalog: boolean,
) {
  const [attached, setWeeks] = useState<string[]>([]);
  const days = view === "week" && !focused ? weekDays(date, weekStart) : [date];
  const weeks = weekWindow(dayKey(days[0]), attached);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const range =
    !visible || view !== "week"
      ? undefined
      : focused
        ? { from: dayKey(date), to: dayKey(offsetDay(date, 1)), timeZone }
        : windowRange(weeks, timeZone);
  const allTasks = catalog || (visible && (view === "calendar" || backlogOpen));
  const plan = usePlan(allTasks, range);
  const workspacePlan = range && !backlogOpen ? plan.windowPlan : plan.data;

  function navigate(nextView: View, nextDate: Date, nextFocused: boolean) {
    if (
      nextView !== "week" ||
      nextFocused ||
      !weeks.includes(dayKey(startOfWeek(nextDate, weekStart)))
    )
      setWeeks([]);
  }
  return { ...plan, workspacePlan, days, weeks, setWeeks, timeZone, navigate };
}

export function useNotebookData({
  view,
  date,
  focused,
  weekStart,
  backlogOpen,
  weeks,
  days,
  filter,
  plan,
}: Period & { weeks: string[]; days: Date[]; filter: SubtypeFilter; plan?: Plan }) {
  const tasks = plan?.tasks ?? [];
  const pages = view === "week" && !focused ? weeks.flatMap(daysInWeek) : days;
  const calendar = view === "calendar" ? { date, weekStart } : undefined;
  const filtering = filter.ids.length > 0;
  const hints = usePlannerTaskHints({
    days: calendar ? [] : pages,
    tasks,
    filter,
    calendar,
    includeUnscheduled: backlogOpen && filtering,
    waitForPlan: !plan,
  });
  const commentDays = calendar ? monthDays(date, weekStart) : pages;
  const start = dayKey(commentDays[0]);
  const end = dayKey(offsetDay(commentDays[commentDays.length - 1], 1));
  // Only Month needs a separate materialization call. Week and Day do this
  // atomically with the range read.
  useCalendarRange(start, end, !!calendar && tasks.some((t) => !!t.recurrence));
  const commentTasks = calendar
    ? hints.visible.filter((task) => commentDays.some((day) => onDay(task, day))).map((t) => t.id)
    : hints.commentTaskIds;
  const targets = hints.loadingPages ? [] : [...commentDays.map(dayKey), ...commentTasks];
  const headingTasks =
    !plan || calendar || (filtering && hints.loading)
      ? undefined
      : hints.visible.filter((task) => days.some((day) => onDay(task, day)));
  return { hints, pages, targets, headingTasks, visible: hints.visible };
}
