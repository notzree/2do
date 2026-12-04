import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { Modal } from "./modal.tsx";
import { api, planKey, queryClient } from "./query.ts";
import type { Plan, Task } from "@2do/api/plan";
import type { Mutate } from "./use-plan.ts";
import { Workday } from "./workday.tsx";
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
      <button
        type="button"
        className={props.compact ? "focus-day" : "find-time-button"}
        title={label}
        aria-label={props.compact ? label + " for " + props.date : label}
        onClick={() => setOpen(true)}
      >
        <CalendarClock size={15} />
        {affected && <span className="schedule-change-dot" aria-hidden="true" />}
        {!props.compact && label}
      </button>
      {open && (
        <Modal title={label} close={() => setOpen(false)}>
          <SchedulePreview {...props} close={() => setOpen(false)} />
        </Modal>
      )}
    </>
  );
}
function SchedulePreview({ date, taskIds, workspace, close }: Props & { close: () => void }) {
  const [day, setDay] = useState(date),
    [days, setDays] = useState(1),
    [start, setStart] = useState(9),
    [end, setEnd] = useState(17);
  const [settings, setSettings] = useState({ date, days: 1, startHour: 9, endHour: 17 });
  const [syncRequest, setSyncRequest] = useState<{
    timeZone: string;
    taskIds?: string[];
    minMinutes?: number;
  }>();
  const request = {
    ...syncRequest,
    ...settings,
    timeZone: syncRequest?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(taskIds && { taskIds }),
  };
  const preview = useQuery({
    queryKey: ["planner", "schedule-preview", workspace?.plan.revision, request],
    staleTime: 0,
    queryFn: async () => (await api.POST("/api/planning/proposals", { body: request })).data!,
  });
  const apply = useMutation({
    mutationFn: async () => {
      if (!preview.data) return;
      await api.POST("/api/planning/apply", { body: preview.data });
      await queryClient.invalidateQueries({ queryKey: planKey });
      close();
    },
  });
  const change = useQuery(syncChangeQuery);
  const format = (v: string) =>
    new Date(v).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return (
    <div className="schedule-preview">
      <p>
        {fullDate(new Date(settings.date + "T12:00:00"))} · {settings.days}{" "}
        {settings.days === 1 ? "day" : "days"} · {request.timeZone}
      </p>
      <details>
        <summary>Availability</summary>
        <form
          className="planning-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!Number.isInteger(days) || !Number.isInteger(start) || !Number.isInteger(end)) return;
            setSettings({ date: day, days, startHour: start, endHour: end });
          }}
        >
          <label>
            Starting
            <input required type="date" value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
          <label>
            Days
            <input
              required
              type="number"
              min="1"
              max="31"
              value={Number.isNaN(days) ? "" : days}
              onChange={(e) => setDays(e.target.valueAsNumber)}
            />
          </label>
          <label>
            From hour
            <input
              required
              type="number"
              min="0"
              max="23"
              value={Number.isNaN(start) ? "" : start}
              onChange={(e) => setStart(e.target.valueAsNumber)}
            />
          </label>
          <label>
            To hour
            <input
              required
              type="number"
              min={Number.isFinite(start) ? start + 1 : 1}
              max="24"
              value={Number.isNaN(end) ? "" : end}
              onChange={(e) => setEnd(e.target.valueAsNumber)}
            />
          </label>
          <button type="submit">Update preview</button>
        </form>
      </details>
      {change.data && !taskIds && (
        <button
          onClick={() => {
            const r = change.data!.request;
            setSyncRequest({ timeZone: r.timeZone, taskIds: r.taskIds, minMinutes: r.minMinutes });
            setSettings({
              date: r.date,
              days: r.days ?? 1,
              startHour: r.startHour ?? 9,
              endHour: r.endHour ?? 17,
            });
            setDay(r.date);
            setDays(r.days ?? 1);
            setStart(r.startHour ?? 9);
            setEnd(r.endHour ?? 17);
          }}
        >
          Review calendar change
        </button>
      )}
      {preview.isPending && <p role="status">Finding available time…</p>}
      {preview.data && (
        <>
          <ul className="planning-list">
            {preview.data.items.map((item) => (
              <li key={item.taskId}>
                <strong>{item.title}</strong>
                {item.sessions.map((s) => (
                  <span key={s.start}>
                    {new Date(s.start).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                    })}{" "}
                    · {format(s.start)}–{format(s.end)}
                    {s.pinned ? " · pinned" : ""}
                  </span>
                ))}
                {item.reason && (
                  <span>
                    {item.reason}
                    {item.missingMinutes > 0
                      ? " · " + item.missingMinutes + " minutes remaining"
                      : ""}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {preview.data.items.some((i) => i.sessions.length) ? (
            <button
              type="button"
              className="primary"
              disabled={apply.isPending || preview.isFetching}
              onClick={() => apply.mutate()}
            >
              Apply sessions
            </button>
          ) : (
            <p>No work sessions fit this range.</p>
          )}
        </>
      )}
      {(preview.error || apply.error) && (
        <p role="alert">
          {(preview.error || apply.error)?.message}{" "}
          <button onClick={() => void preview.refetch()}>Refresh preview</button>
        </p>
      )}
      {workspace && <Workday day={settings.date} {...workspace} />}
    </div>
  );
}
