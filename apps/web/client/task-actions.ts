import type { Task } from "@2do/api/plan";
import { dayKey, offsetDay } from "./calendar.ts";

// A shortcut should never erase a time, a series, or reserved work sessions.
// Rich schedules stay editable on the task page.
export function quickDays(task: Task, today: Date) {
  if (
    task.kind !== "task" ||
    task.status !== "planned" ||
    task.recurrence ||
    task.seriesId ||
    task.workSessions?.length ||
    (task.schedule && (task.schedule.type !== "day" || task.schedule.endDateExclusive))
  )
    return [];
  const current = task.schedule?.date ?? task.currentDay;
  const monday = (8 - today.getDay()) % 7 || 7;
  return [
    { label: "Today", date: dayKey(today) },
    { label: "Tomorrow", date: dayKey(offsetDay(today, 1)) },
    ...(monday > 1 ? [{ label: "Next Monday", date: dayKey(offsetDay(today, monday)) }] : []),
    ...(current ? [{ label: "Backlog", date: null }] : []),
  ].filter(({ date }) => date !== current);
}

export function requestTaskMenu(row: Element) {
  const { left, top, width, height } = row.getBoundingClientRect();
  row.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: left + Math.min(width / 2, 40),
      clientY: top + Math.min(height, 36),
    }),
  );
}
