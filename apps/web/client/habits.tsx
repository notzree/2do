import { useState, useSyncExternalStore } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleMinus,
  History,
  Repeat2,
  RotateCcw,
} from "lucide-react";
import { habitReport, type Habit, type HabitOccurrence } from "@2do/api/planning";
import { HabitComposer } from "./habit-editor.tsx";
import { dayKey, offsetDay } from "./calendar.ts";
import {
  clockLabel,
  ended,
  habitHistory,
  habitState,
  labeledDay,
  scheduleLabel,
  shiftDay,
  shortDay,
  summaryLabel,
} from "./habit-model.ts";
import { Modal } from "./modal.tsx";
import { refreshPlannerChange } from "./planner-cache.ts";
import { api } from "./query.ts";
import { Button } from "./ui/button.tsx";
import "./habits.css";

type Inspect = (taskId: string) => void;

// A habit dashboard often stays open overnight. Refresh the date once at the
// next local midnight, including 23- and 25-hour days, and on returning to it.
const currentDay = () => dayKey(new Date());
function watchDay(update: () => void) {
  let timer: number;
  const arm = () => {
    window.clearTimeout(timer);
    const now = new Date();
    timer = window.setTimeout(refresh, +offsetDay(now, 1) - +now);
  };
  function refresh() {
    update();
    arm();
  }
  arm();
  document.addEventListener("visibilitychange", refresh);
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", refresh);
  };
}

function HabitCheck({ entry, title }: { entry: HabitOccurrence; title: string }) {
  const client = useQueryClient();
  const change = useMutation({
    scope: { id: "planner-writes" },
    mutationFn: (status: HabitOccurrence["status"]) =>
      api.PATCH("/api/tasks/{id}", {
        params: { path: { id: entry.id } },
        body: { revision: entry.revision, status },
      }),
    onSettled: (_, _err, status) =>
      refreshPlannerChange(
        client,
        {
          kind: "update",
          id: entry.id,
          completing: status === "completed",
        },
        true,
      ),
  });
  const status = change.isPending ? change.variables : entry.status;
  const label = title + " on " + labeledDay(entry.day);
  const planned = status === "planned";
  return (
    <div className="habit-check" data-status={status}>
      {planned ? (
        <>
          <Button
            variant="ghost"
            size="xs"
            disabled={change.isPending}
            aria-label={"Skip " + label}
            onClick={() => change.mutate("cancelled")}
          >
            Skip
          </Button>
          <Button
            size="sm"
            className="habit-done"
            disabled={change.isPending}
            aria-label={"Mark " + label + " done"}
            onClick={() => change.mutate("completed")}
          >
            <Circle aria-hidden="true" /> Done
          </Button>
        </>
      ) : (
        <>
          <span>
            {status === "completed" ? (
              <CircleCheck size={16} aria-hidden="true" />
            ) : (
              <CircleMinus size={16} aria-hidden="true" />
            )}
            {status === "completed" ? "Done" : "Skipped"}
          </span>
          <Button
            size="icon"
            variant="ghost"
            disabled={change.isPending}
            title="Reopen"
            aria-label={"Reopen " + label}
            onClick={() => change.mutate("planned")}
          >
            <RotateCcw aria-hidden="true" />
          </Button>
        </>
      )}
      {change.error && <p role="alert">{change.error.message}</p>}
    </div>
  );
}

function EndHabit({
  habit,
  revision,
  close,
}: {
  habit: Habit;
  revision: number;
  close: () => void;
}) {
  const client = useQueryClient();
  const stop = useMutation({
    scope: { id: "planner-writes" },
    mutationFn: () =>
      api.POST("/api/planning/series/{id}", {
        params: { path: { id: habit.id } },
        body: { revision, scope: "all", stop: true },
      }),
    onSuccess: close,
    onSettled: () => refreshPlannerChange(client, { kind: "delete", id: habit.id }, true),
  });
  return (
    <Modal
      title={"End “" + habit.title + "”?"}
      alert
      className="habit-dialog"
      close={() => !stop.isPending && close()}
    >
      <p className="habit-confirm">
        {habit.firstDay > currentDay()
          ? "The first task will be cancelled. Future repeats stop."
          : "Today’s task and your history stay in the notebook. Future repeats stop."}{" "}
        Edited future tasks stay on their dates as separate tasks.
      </p>
      {stop.error && <p role="alert">{stop.error.message}</p>}
      <div className="habit-dialog-actions">
        <Button variant="ghost" disabled={stop.isPending} onClick={close}>
          Keep habit
        </Button>
        <Button variant="destructive" disabled={stop.isPending} onClick={() => stop.mutate()}>
          {stop.isPending ? "Ending…" : "End habit"}
        </Button>
      </div>
    </Modal>
  );
}

function HistoryEntries({
  habit,
  today,
  inspect,
}: {
  habit: Habit;
  today: string;
  inspect: Inspect;
}) {
  if (!habit.occurrences.length)
    return <p className="habit-note">No scheduled tasks in this period.</p>;
  return (
    <ul className="habit-log">
      {[...habit.occurrences].reverse().map((entry) => (
        <li key={entry.id}>
          <button
            type="button"
            className="habit-date"
            onClick={() => inspect(entry.id)}
            aria-label={"Open " + habit.title + " on " + labeledDay(entry.day)}
          >
            <time dateTime={entry.day}>{labeledDay(entry.day)}</time>
            <ArrowUpRight size={13} aria-hidden="true" />
            {entry.scheduledDay && entry.scheduledDay !== entry.day ? (
              <small>Moved to {shortDay(entry.scheduledDay)}</small>
            ) : (
              habitState(entry, today) === "unlogged" && <small>Unlogged</small>
            )}
          </button>
          <HabitCheck title={habit.title} entry={entry} />
        </li>
      ))}
    </ul>
  );
}

type HistoryProps = {
  habit: Habit;
  today: string;
  days: string[];
  revision: number;
  inspect: Inspect;
};
function HistoryRow({ habit, today, days, revision, inspect }: HistoryProps) {
  const [open, toggle] = useState(false);
  const [confirm, askToEnd] = useState(false);
  const dots = habitHistory(habit, days, today);
  const done = ended(habit, today);
  const label = summaryLabel(habit);
  const hint = done
    ? "Ended " + shortDay(habit.stoppedOn ?? habit.recurrence.until!)
    : habit.nextDay && days[days.length - 1] === today
      ? "Next " + labeledDay(habit.nextDay)
      : scheduleLabel(habit.recurrence);
  return (
    <li className="habit-history-row">
      <button
        type="button"
        className="habit-summary"
        aria-expanded={open}
        aria-label={habit.title + " history, " + label}
        onClick={() => toggle(!open)}
      >
        <span className="habit-name">
          <strong>{habit.title}</strong>
          <small>{hint}</small>
        </span>
        <span className="habit-trail">
          <span className="habit-strip" aria-hidden="true">
            {dots.map(({ day, state }) => (
              <span key={day} data-state={state} title={labeledDay(day) + " · " + state}>
                {state === "done" && <Check size={10} strokeWidth={3} />}
              </span>
            ))}
          </span>
          <small>{label}</small>
        </span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open && (
        <div className="habit-details">
          <div className="habit-management">
            <span>
              <Repeat2 size={14} aria-hidden="true" /> {scheduleLabel(habit.recurrence)}
              {habit.clock && " · " + clockLabel(habit.clock)}
              {habit.durationMinutes && " · " + habit.durationMinutes + " min"}
            </span>
            <Button variant="ghost" onClick={() => inspect(habit.id)}>
              Open task <ArrowUpRight aria-hidden="true" />
            </Button>
            {!done && (
              <Button variant="destructive" onClick={() => askToEnd(true)}>
                End habit
              </Button>
            )}
          </div>
          <HistoryEntries habit={habit} today={today} inspect={inspect} />
        </div>
      )}
      {confirm && <EndHabit habit={habit} revision={revision} close={() => askToEnd(false)} />}
    </li>
  );
}

function TodayList({
  habits,
  today,
  inspect,
}: {
  habits: Habit[];
  today: string;
  inspect: Inspect;
}) {
  const entries = habits
    .flatMap((habit) =>
      habit.occurrences
        .filter((entry) => entry.scheduledDay === today)
        .map((entry) => ({ entry, habit })),
    )
    .sort(
      (a, b) =>
        (a.habit.clock ?? "99").localeCompare(b.habit.clock ?? "99") ||
        a.habit.title.localeCompare(b.habit.title),
    );
  const completed = entries.filter(({ entry }) => entry.status === "completed").length;
  const skipped = entries.filter(({ entry }) => entry.status === "cancelled").length;
  return (
    <section className="habit-today" aria-label="Today">
      <div className="habit-section-title">
        <h2>Today</h2>
        {entries.length > 0 && (
          <span role="status">
            {completed} of {entries.length} done{skipped > 0 && " · " + skipped + " skipped"}
          </span>
        )}
      </div>
      {!entries.length && <p className="habit-note">No habits scheduled for today.</p>}
      <ul>
        {entries.map(({ habit, entry }) => (
          <li key={entry.id}>
            <button type="button" className="habit-name" onClick={() => inspect(entry.id)}>
              <strong>{habit.title}</strong>
              <small>
                {habit.clock ? clockLabel(habit.clock) : "Any time"}
                {habit.durationMinutes && " · " + habit.durationMinutes + " min"}
                {habit.tags?.map((label) => (
                  <span key={label}>#{label}</span>
                ))}
              </small>
            </button>
            <HabitCheck entry={entry} title={habit.title} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function HistoryControls({
  through,
  today,
  select,
}: {
  through: string;
  today: string;
  select: (date: string) => void;
}) {
  const next = shiftDay(through, 28);
  return (
    <div className="habit-history-controls">
      <Button
        size="icon"
        variant="ghost"
        aria-label="Previous 28 days"
        onClick={() => select(shiftDay(through, -28))}
      >
        <ChevronLeft aria-hidden="true" />
      </Button>
      <span>
        {shortDay(shiftDay(through, -27))} – {shortDay(through)}
        {through.slice(0, 4) !== today.slice(0, 4) && ", " + through.slice(0, 4)}
      </span>
      <Button
        size="icon"
        variant="ghost"
        aria-label="Next 28 days"
        disabled={through === today}
        onClick={() => select(next > today ? today : next)}
      >
        <ChevronRight aria-hidden="true" />
      </Button>
    </div>
  );
}

function HabitList({
  today,
  through,
  select,
  inspect,
}: {
  today: string;
  through: string;
  select: (day: string) => void;
  inspect: Inspect;
}) {
  const query = useInfiniteQuery({
    queryKey: ["planner", "habits", through],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      habitReport.parse(
        (
          await api.GET("/api/planning/habits", {
            signal,
            params: { query: { date: through, after: pageParam, detail: "daily" } },
          })
        ).data,
      ),
    getNextPageParam: (last) => last.nextCursor,
  });
  if (query.isPending)
    return (
      <div className="habit-placeholder" role="status" aria-label="Loading habits">
        <span />
        <span />
      </div>
    );
  if (query.isError && !query.data)
    return (
      <p role="alert">
        {query.error.message} <Button onClick={() => query.refetch()}>Try again</Button>
      </p>
    );
  const habits = query.data.pages
    .flatMap((page) => page.habits)
    .filter((habit) => through === today || habit.firstDay <= through)
    .sort(
      (a, b) =>
        Number(ended(a, through)) - Number(ended(b, through)) || a.title.localeCompare(b.title),
    );
  if (!habits.length && through === today && !query.hasNextPage)
    return (
      <div className="habit-empty">
        <History size={24} aria-hidden="true" />
        <h2>Start with one routine</h2>
        <p>Describe it above, then review the days. Each repeat appears as a task in your week.</p>
        <Button variant="ghost" onClick={() => select(shiftDay(today, -28))}>
          View earlier history
        </Button>
      </div>
    );
  const days = Array.from({ length: 28 }, (_, i) => shiftDay(through, i - 27));
  const revision = query.data.pages[query.data.pages.length - 1].revision;
  return (
    <>
      {through === today && <TodayList habits={habits} today={today} inspect={inspect} />}
      <section className="habit-history" aria-label="Habit history">
        <div className="habit-section-title">
          <h2>History</h2>
          <HistoryControls through={through} today={today} select={select} />
        </div>
        <div className="habit-legend">
          <span data-state="done">Done</span>
          <span data-state="skipped">Skipped</span>
          <span data-state="unlogged">Unlogged</span>
          {through !== today && (
            <Button variant="ghost" size="xs" onClick={() => select(today)}>
              Back to today
            </Button>
          )}
        </div>
        {!habits.length && <p className="habit-note">No recorded habits in these four weeks.</p>}
        <ul>
          {habits.map((habit) => (
            <HistoryRow
              key={habit.id}
              habit={habit}
              today={today}
              days={days}
              revision={revision}
              inspect={inspect}
            />
          ))}
        </ul>
        {query.error && <p role="alert">{query.error.message}</p>}
        {query.hasNextPage && (
          <Button disabled={query.isFetching} onClick={() => query.fetchNextPage()}>
            {query.isFetchingNextPage ? "Loading…" : "More habits"}
          </Button>
        )}
      </section>
    </>
  );
}

export function Habits({
  today: initialDay,
  timeZone,
  inspect,
}: {
  today: string;
  timeZone: string;
  inspect: Inspect;
}) {
  const today = useSyncExternalStore(watchDay, currentDay, () => initialDay);
  const [historyDate, choose] = useState<string | null>(null);
  return (
    <div className="habits-page">
      <div className="habit-page-title">
        <h1>Habits</h1>
        <time dateTime={today}>{labeledDay(today)}</time>
      </div>
      <HabitComposer today={today} timeZone={timeZone} onSaved={() => choose(null)} />
      <HabitList
        today={today}
        through={historyDate ?? today}
        inspect={inspect}
        select={(day) => choose(day === today ? null : day)}
      />
    </div>
  );
}
