import { TaskList, type ListActions } from "./agenda.tsx";
import { dayKey, formatDate } from "./calendar.ts";
import { RecoverySummary } from "./recovery.tsx";
import { DayHeading } from "./day-heading.tsx";
import { CarryoverShadow } from "./carryover-shadow.tsx";
import type { notebookTaskGroup } from "./planner-task-filter.ts";

export function FilteredNotebookDays({ groups, actions, focused, select, focus }: {
  groups: ReturnType<typeof notebookTaskGroup>[];
  actions: ListActions;
  focused: boolean;
  select: (day: Date) => void;
  focus: (day: Date) => void;
}) {
  return groups.map(({ day, rows, carried }) => {
    const key = dayKey(day);
    return <article className="day-sheet" key={key} id={"day-" + key} data-day={key} tabIndex={-1}
      aria-label={formatDate(day, { dateStyle: "full" })} onFocusCapture={() => select(day)}
      data-contents-label={focused ? "Tasks" : formatDate(day, { weekday: "short", month: "short", day: "numeric" })}>
      {focused ? <RecoverySummary day={key} /> : <DayHeading day={day} vim={false} toggleFocus={() => focus(day)} />}
      {carried.map(task => <CarryoverShadow key={task.id} task={task} day={key} />)}
      {rows.length > 0 && <TaskList tasks={rows} day={day} {...actions} />}
    </article>;
  });
}
