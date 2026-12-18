import { TaskCheckbox } from "./task-status-picker.tsx";
import { InspectButton, TaskMenu } from "./task-menu.tsx";
import { ReminderPicker } from "./item-reminder.tsx";
import { RecoveryRange, RecoverySummary } from "./recovery.tsx";
import { ChartNoAxesColumn, Columns3 } from "lucide-react";
import { TaskTitle } from "./task-title.tsx";
import { CommentMarkerButton } from "./notebook-comments.tsx";
import type { Mutate } from "./use-plan.ts";
import { useState } from "react";
import { TaskFilterFeedback, type FilterResultsState } from "./subtype-filter-menu.tsx";
import { useQuery } from "@tanstack/react-query";
import type { Task } from "@2do/api/plan";
import { DailyGoalDetails, PluginReports } from "./plugin-reports.tsx";
import { historyQuery } from "./plugin-report-api.ts";
import { goalsByDay, monthRange } from "./report-format.ts";
import type { Section } from "./settings-sections.ts";
import {
  dayKey,
  formatDate,
  fullDate,
  monthDays,
  offsetDay,
  onDay,
  dueDay,
  scheduleStart,
  timeRange,
  type WeekStart,
} from "./calendar.ts";
import "./month-calendar.css";

type Props = {
  date: Date;
  weekStart: WeekStart;
  tasks: Task[];
  update: Mutate["updateTask"];
  busy: boolean;
  open: (task: Task) => void;
  select: (day: Date) => void;
  openWeek: () => void;
  onFocusRequested?: () => void;
  openSettings: (section: Section, anchor?: string) => void;
  filter?: { results: FilterResultsState; clear: () => void };
};

export function MonthCalendar({
  date,
  weekStart,
  tasks,
  update,
  busy,
  open,
  select,
  openWeek,
  onFocusRequested,
  openSettings,
  filter,
}: Props) {
  const [reportsOpen, setReportsOpen] = useState(false);
  const range = monthRange(date);
  const history = useQuery({ ...historyQuery(range.from, range.to), enabled: !reportsOpen });
  const goals = goalsByDay(history.data ?? []);
  const days = monthDays(date, weekStart);
  const selected = dayKey(date);
  const today = dayKey(new Date());
  const itemsOn = (day: Date, key: string) =>
    tasks.filter(
      (task) => (filter || task.parentId === null || dueDay(task) === key) && onDay(task, day),
    );
  const selectedItems = itemsOn(date, selected);
  return (
    <>
      <section aria-label="Month calendar">
        <div className="calendar-heading">
          <h1>{formatDate(date, { month: "long", year: "numeric" })}</h1>
          <div className="calendar-nav">
            <button
              className="calendar-open-week"
              type="button"
              aria-pressed={reportsOpen}
              onClick={() => setReportsOpen(!reportsOpen)}
            >
              <ChartNoAxesColumn size={15} /> Reports
            </button>
            <button
              className="calendar-open-week"
              aria-label={`Open week containing ${fullDate(date)}`}
              onClick={openWeek}
            >
              <Columns3 size={15} />
              Open week
            </button>
          </div>
        </div>
        {!reportsOpen && filter && (
          <TaskFilterFeedback
            results={filter.results}
            clear={filter.clear}
            empty={!tasks.some((task) => days.some((day) => onDay(task, day)))}
            message="No matching tasks on this calendar."
          />
        )}
        {reportsOpen ? (
          <PluginReports
            key={range.from}
            date={date}
            weekStart={weekStart}
            manage={() => openSettings("goals", "daily-targets")}
            openPlugins={() => openSettings("plugins")}
          />
        ) : (
          <div className="calendar-grid">
            {days.slice(0, 7).map((day) => (
              <span className="calendar-weekday" key={day.getDay()}>
                {formatDate(day, { weekday: "short" })}
              </span>
            ))}
            {days.map((day) => {
              const key = dayKey(day);
              const items = itemsOn(day, key);
              const entries = goals.get(key) ?? [];
              const met = entries.filter(({ entry }) => entry.outcome === "met").length;
              const progress = entries.filter(({ entry }) => entry.outcome === "inProgress").length;
              const unknown = entries.filter(({ entry }) => entry.outcome === "unknown").length;
              const goalSummary = entries.length
                ? progress === entries.length
                  ? "In progress"
                  : unknown === entries.length
                    ? "Goals unknown"
                    : met + "/" + entries.length + " goals met"
                : "";
              return (
                <div
                  className="calendar-cell"
                  key={key}
                  data-outside={day.getMonth() !== date.getMonth()}
                >
                  <button
                    className="calendar-date-button"
                    data-calendar-day={key}
                    ref={key === selected && onFocusRequested ? node => {
                      if (!node) return;
                      node.focus();
                      onFocusRequested();
                    } : undefined}
                    aria-current={key === today ? "date" : undefined}
                    aria-pressed={key === selected}
                    aria-label={
                      `${fullDate(day)}, ${items.length} scheduled` +
                      (goalSummary ? ", " + goalSummary : "")
                    }
                    onClick={() => select(day)}
                  >
                    {day.getDate()}
                  </button>
                  {goalSummary && (
                    <span className="calendar-goal-count" aria-hidden="true">
                      {goalSummary}
                    </span>
                  )}
                  <CommentMarkerButton
                    target={key}
                    label={fullDate(day)}
                    otherTargets={items.map((t) => t.id)}
                  />
                  {items.length > 0 && (
                    <>
                      <span className="calendar-task-count" aria-hidden="true">
                        {items.length}
                      </span>
                      <CalendarTasks
                        items={items}
                        day={key}
                        selected={key === selected}
                        update={update}
                        open={open}
                        busy={busy}
                      />
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
      {!reportsOpen && (
        <>
          <section className="calendar-selected-day">
            <h2>{fullDate(date)}</h2>
            {selectedItems.length ? (
              <CalendarTasks
                items={selectedItems}
                day={selected}
                selected
                expanded
                update={update}
                open={open}
                busy={busy}
              />
            ) : (
              <p className="muted">{filter ? "No matching tasks." : "Nothing scheduled."}</p>
            )}
          </section>
          <RecoveryRange from={range.from} to={range.to}>
            <RecoverySummary day={selected} />
          </RecoveryRange>
          {history.error && (
            <p role="alert" className="error">
              {history.error.message}{" "}
              <button onClick={() => void history.refetch()}>Retry goals</button>
            </p>
          )}
          {!!history.data?.length && (
            <DailyGoalDetails
              entries={goals.get(selected) ?? []}
              day={selected}
              manage={() => openSettings("goals", "daily-targets")}
            />
          )}
          <UpcomingTasks
            tasks={tasks}
            date={date}
            filter={filter}
            update={update}
            open={open}
            busy={busy}
          />
        </>
      )}
    </>
  );
}

function CalendarTasks({
  items,
  day,
  selected,
  expanded,
  open,
  update,
  busy,
}: Pick<Props, "open" | "update" | "busy"> & {
  items: Task[];
  day: string;
  selected: boolean;
  expanded?: boolean;
}) {
  return (
    <ul className="calendar-tasks">
      {items.map((task) => (
        <TaskMenu key={task.id} task={task} inspect={() => open(task)} update={update} busy={busy}>
          <li data-status={task.status}>
            <TaskCheckbox task={task} update={update} busy={busy} />
            {!task.deadlineEventId && dueDay(task) === day && (
              <small>{task.kind === "event" ? "Deadline" : "Due"}</small>
            )}
            <TaskTitle
              task={task}
              update={update}
              data-completed={task.completed}
              title={task.title}
              onClick={() => open(task)}
            />
            {selected && task.status === "planned" && <ReminderPicker task={task} />}
            <CommentMarkerButton task target={task.id} label={task.title} />
            {expanded && <InspectButton task={task} inspect={() => open(task)} />}
          </li>
        </TaskMenu>
      ))}
    </ul>
  );
}

function UpcomingTasks({
  tasks,
  date,
  filter,
  update,
  open,
  busy,
}: Pick<Props, "tasks" | "date" | "filter" | "update" | "open" | "busy">) {
  const nextDay = offsetDay(date, 1);
  const upcoming = tasks
    .flatMap((task) => {
      if (task.status !== "planned") return [];
      if ((filter || task.parentId === null) && task.schedule)
        return [{ task, start: scheduleStart(task.schedule) }];
      if (task.deadlineEventId || !task.due) return [];
      const start = new Date(task.due.type === "day" ? task.due.date + "T00:00:00" : task.due.at);
      return [{ task, start }];
    })
    .filter(({ start }) => start >= nextDay)
    .sort((a, b) => +a.start - +b.start)
    .slice(0, 3);
  return (
    <section className="calendar-upcoming" aria-labelledby="upcoming-heading">
      <h2 id="upcoming-heading">Upcoming</h2>
      {upcoming.length ? (
        <ul>
          {upcoming.map(({ task, start }) => (
            <TaskMenu
              key={task.id}
              task={task}
              inspect={() => open(task)}
              update={update}
              busy={busy}
            >
              <li data-status={task.status}>
                <TaskCheckbox task={task} update={update} busy={busy} />
                <TaskTitle task={task} update={update} onClick={() => open(task)}>
                  <time dateTime={dayKey(start)}>
                    {formatDate(start, { month: "short", day: "numeric" })}
                  </time>
                  <strong>{task.title}</strong>
                  <span>
                    {!task.schedule && task.due ? "Deadline" : timeRange(task) || "All day"}
                  </span>
                </TaskTitle>
                <InspectButton task={task} inspect={() => open(task)} />
              </li>
            </TaskMenu>
          ))}
        </ul>
      ) : (
        <p className="muted">
          {filter ? "No matching upcoming tasks." : "No upcoming items scheduled."}
        </p>
      )}
    </section>
  );
}
