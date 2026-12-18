import { Button } from "./ui/button.tsx";
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarClock, Clock3, Pencil, Pin } from "lucide-react";
import { Modal } from "./modal.tsx";
import { api, planKey, queryClient } from "./query.ts";
import type { Plan, Task } from "@2do/api/plan";
import type { Mutate } from "./use-plan.ts";
import { Workday } from "./workday.tsx";
import { proposal, type PlanRequest, type ScheduleProposal } from "@2do/api/planning";
import { PlannerDatePicker } from "./planner-date-picker.tsx";
import { fullDate } from "./calendar.ts";
type Props = {
  date: string;
  taskIds?: string[];
  compact?: boolean;
  workspace?: { plan: Plan; mutate: Mutate; inspect: (t: Task) => void };
};
const syncChangeQuery = {
  queryKey: ["planner", "calendar-change"],
  queryFn: async () => (await api.GET("/api/planning/calendar-change")).data ?? null,
};
export function FindTime(props: Props) {
  const [open, setOpen] = useState(false);
  const { data: change } = useQuery({ ...syncChangeQuery, enabled: !!props.compact });
  const affected = props.compact && change?.request.date === props.date;
  const label = props.taskIds ? "Find time" : affected ? "Review calendar change" : "Plan day";
  return (
    <>
      <Button
        variant={props.compact ? "ghost" : "outline"}
        size={props.compact ? "icon" : props.taskIds ? "xs" : "sm"}
        className={props.compact ? "focus-day" : "find-time-button"}
        title={label}
        aria-label={props.compact ? label + " for " + props.date : label}
        onClick={() => setOpen(true)}
      >
        <CalendarClock size={15} />
        {affected && <span className="schedule-change-dot" aria-hidden="true" />}
        {!props.compact && label}
      </Button>
      {open && (
        <Modal className="schedule-dialog" title={label} close={() => setOpen(false)}>
          <SchedulePreview {...props} close={() => setOpen(false)} />
        </Modal>
      )}
    </>
  );
}
type Availability = Pick<PlanRequest, "date" | "days" | "startHour" | "endHour">;
const clockValue = (hour: number) => String(hour % 24).padStart(2, "0") + ":00";
function durationLabel(minutes: number) {
  if (minutes < 60) return minutes + " min";
  return Math.floor(minutes / 60) + " hr" + (minutes % 60 ? " " + (minutes % 60) + " min" : "");
}
function AvailabilityForm({
  settings,
  save,
  cancel,
}: {
  settings: Availability;
  save: (value: Availability) => void;
  cancel: () => void;
}) {
  const [error, setError] = useState("");
  return (
    <form
      className="schedule-availability"
      onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const startHour = Number(String(fields.get("start")).split(":")[0]);
        const endHour = Number(String(fields.get("end")).split(":")[0]) || 24;
        if (endHour <= startHour) {
          setError("Choose an end time after the start.");
          return;
        }
        save({
          date: String(fields.get("date")),
          days: Number(fields.get("days")),
          startHour,
          endHour,
        });
      }}
    >
      <PlannerDatePicker label="Starting day" name="date" defaultValue={settings.date} required />
      <label>
        Number of days
        <input required type="number" name="days" min="1" max="31" defaultValue={settings.days} />
      </label>
      <label>
        From
        <input
          required
          type="time"
          name="start"
          step="3600"
          defaultValue={clockValue(settings.startHour)}
        />
      </label>
      <label>
        Until
        <input
          required
          type="time"
          name="end"
          step="3600"
          defaultValue={clockValue(settings.endHour)}
        />
      </label>
      {error && <small role="alert">{error}</small>}
      <div className="actions">
        <button type="button" className="plain" onClick={cancel}>
          Cancel
        </button>
        <button type="submit">Update preview</button>
      </div>
    </form>
  );
}
function SessionList({ proposal }: { proposal: ScheduleProposal }) {
  const { timeZone } = proposal.request;
  const dayFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, {
        timeZone,
        weekday: "short",
        month: "short",
        day: "numeric",
      }),
    [timeZone],
  );
  const timeFormat = useMemo(
    () => new Intl.DateTimeFormat(undefined, { timeZone, hour: "numeric", minute: "2-digit" }),
    [timeZone],
  );
  const sessions = proposal.items
    .flatMap((item) =>
      item.sessions.map((session) => ({ ...session, title: item.title, id: item.taskId })),
    )
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const groups = Map.groupBy(sessions, (session) => dayFormat.format(new Date(session.start)));
  const unfinished = proposal.items.filter((item) => item.reason || item.missingMinutes > 0);
  const minutes = (start: string, end: string) =>
    Math.round((Date.parse(end) - Date.parse(start)) / 60000);
  return (
    <section className="session-list" aria-label="Suggested sessions">
      <header>
        <h3>Suggested sessions</h3>
        {sessions.length > 0 && (
          <small>
            {sessions.length} {sessions.length === 1 ? "session" : "sessions"} ·{" "}
            {durationLabel(sessions.reduce((sum, s) => sum + minutes(s.start, s.end), 0))}
          </small>
        )}
      </header>
      {[...groups].map(([day, rows]) => (
        <section key={day} className="session-day">
          {proposal.request.days > 1 && <h4>{day}</h4>}
          <ol>
            {rows.map((s) => (
              <li key={s.id + s.start}>
                <div className="session-time">
                  <time dateTime={s.start}>{timeFormat.format(new Date(s.start))}</time>
                  <time dateTime={s.end}>{timeFormat.format(new Date(s.end))}</time>
                </div>
                <div className="session-task">
                  <strong>{s.title}</strong>
                  <small>
                    <Clock3 size={12} />
                    {durationLabel(minutes(s.start, s.end))}
                    {s.pinned && (
                      <>
                        <Pin size={12} /> Pinned
                      </>
                    )}
                  </small>
                </div>
              </li>
            ))}
          </ol>
        </section>
      ))}
      {!sessions.length && (
        <p className="schedule-empty">
          No work sessions fit this range. Adjust availability to try another window.
        </p>
      )}
      {unfinished.length > 0 && (
        <div className="unscheduled">
          <h4>Unscheduled work</h4>
          {unfinished.map((item) => (
            <p key={item.taskId}>
              <strong>{item.title}</strong>
              <small>
                {[
                  item.reason,
                  item.missingMinutes > 0 && durationLabel(item.missingMinutes) + " remaining",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </p>
          ))}
        </div>
      )}
    </section>
  );
}
function SchedulePreview({ date, taskIds, workspace, close }: Props & { close: () => void }) {
  const [settings, setSettings] = useState<Availability>({
    date,
    days: 1,
    startHour: 9,
    endHour: 17,
  });
  const [editing, setEditing] = useState(false);
  const [syncRequest, setSyncRequest] = useState<PlanRequest>();
  const request = {
    ...syncRequest,
    ...settings,
    timeZone: syncRequest?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(taskIds && { taskIds }),
  };
  const preview = useQuery({
    queryKey: ["planner", "schedule-preview", workspace?.plan.revision, request],
    staleTime: 0,
    queryFn: async () =>
      proposal.parse((await api.POST("/api/planning/proposals", { body: request })).data),
  });
  const apply = useMutation({
    mutationFn: async (body: ScheduleProposal) => {
      await api.POST("/api/planning/apply", { body });
      await queryClient.invalidateQueries({ queryKey: planKey });
      close();
    },
  });
  const change = useQuery(syncChangeQuery);
  return (
    <div className="schedule-preview">
      <p className="schedule-date">
        {fullDate(new Date(settings.date + "T12:00:00"))}
        {settings.days > 1 && " · " + settings.days + " days"}
      </p>
      <div className="availability-strip">
        <CalendarClock size={19} aria-hidden="true" />
        <div>
          <strong>Availability</strong>
          <small>
            {clockValue(settings.startHour)}–
            {settings.endHour === 24 ? "24:00" : clockValue(settings.endHour)} · {request.timeZone}
          </small>
        </div>
        <button
          type="button"
          className="plain"
          aria-expanded={editing}
          onClick={() => setEditing(!editing)}
        >
          <Pencil size={13} /> Edit
        </button>
      </div>
      {editing && (
        <AvailabilityForm
          settings={settings}
          cancel={() => setEditing(false)}
          save={(next) => {
            setSettings(next);
            setEditing(false);
          }}
        />
      )}
      {change.data && !taskIds && (
        <button
          onClick={() => {
            const r = change.data!.request;
            setSyncRequest({
              ...r,
              days: r.days ?? 1,
              startHour: r.startHour ?? 9,
              endHour: r.endHour ?? 17,
              minMinutes: r.minMinutes ?? 5,
            });
            setSettings({
              date: r.date,
              days: r.days ?? 1,
              startHour: r.startHour ?? 9,
              endHour: r.endHour ?? 17,
            });
            setEditing(false);
          }}
        >
          Review calendar change
        </button>
      )}
      {preview.isPending && <p role="status">Finding available time…</p>}
      {preview.data && <SessionList proposal={preview.data} />}
      {(preview.error || apply.error) && (
        <p role="alert">
          {(preview.error || apply.error)?.message}{" "}
          <button
            onClick={() => {
              apply.reset();
              void preview.refetch();
            }}
          >
            Refresh preview
          </button>
        </p>
      )}
      {workspace && <Workday day={settings.date} {...workspace} />}
      {preview.data?.items.some((item) => item.sessions.length) && (
        <footer className="schedule-footer">
          <button
            type="button"
            className="primary"
            disabled={editing || apply.isPending || preview.isFetching || preview.isError}
            onClick={() => preview.data && apply.mutate(preview.data)}
          >
            {apply.isPending ? "Applying…" : "Apply sessions"}
          </button>
        </footer>
      )}
    </div>
  );
}
