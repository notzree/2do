import { Bell, BellRing } from "lucide-react";
import { createContext, useContext, useMemo, type ReactNode, useId, useState } from "react";
import type { Task } from "@2do/api/plan";
import { api, queryClient, planKey } from "./query.ts";
import { useMutation, useQuery } from "@tanstack/react-query";

import { notificationQuery } from "./reminder-display.ts";
const activeReminders = createContext<ReadonlyMap<string, string>>(new Map());
export function NotebookReminderStatus({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  const { data } = useQuery({ ...notificationQuery, enabled: active });
  const items = useMemo(() => {
    const result = new Map<string, string>();
    if (data && !data.settings.paused)
      for (const r of data.rules)
        if (r.taskId && r.enabled)
          result.set(
            r.taskId,
            r.deliveryNote ??
              (r.nextAt
                ? new Date(r.nextAt).toLocaleString(undefined, { timeZoneName: "short" })
                : "Waiting for a matching time"),
          );
    return result;
  }, [data]);
  return <activeReminders.Provider value={items}>{children}</activeReminders.Provider>;
}
export function ReminderPicker({ task }: { task: Task }) {
  const next = useContext(activeReminders).get(task.id);
  const [open, setOpen] = useState(false),
    id = useId();
  return (
    <span className="planning-reminder" contentEditable={false}>
      <button
        type="button"
        className="plain"
        aria-expanded={open}
        aria-controls={id}
        title={next ? "Reminder · " + next : "Remind me"}
        aria-label={"Remind me about " + task.title}
        onClick={() => setOpen(!open)}
      >
        {next || task.reminder ? <BellRing size={15} /> : <Bell size={15} />}
      </button>
      {open && <ReminderOptions task={task} id={id} close={() => setOpen(false)} />}
    </span>
  );
}
function useSaveReminder(task: Task, at: string, close: () => void) {
  return useMutation({
    mutationFn: async (reminder: Task["reminder"] | "inherit" | "absolute") => {
      if (reminder === "absolute")
        await api.PUT("/api/reminders/{id}", {
          params: { path: { id: crypto.randomUUID() } },
          body: {
            title: task.title,
            taskId: task.id,
            enabled: true,
            trigger: { kind: "at", at: new Date(at).toISOString() },
          },
        });
      else
        await api.PATCH("/api/tasks/{id}", {
          params: { path: { id: task.id } },
          body: {
            revision: task.revision,
            ...(reminder === "inherit" ? { inheritReminder: true } : { reminder }),
          },
        });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: planKey }),
        queryClient.invalidateQueries({ queryKey: notificationQuery.queryKey }),
      ]);
      close();
    },
  });
}
function DeliveryPreview({
  task,
  anchor,
  minutes,
}: {
  task: Task;
  anchor: "start" | "due";
  minutes: number;
}) {
  const valid = Number.isInteger(minutes) && minutes >= 0 && minutes <= 43200;
  const query = useQuery({
    queryKey: ["planner", "reminder-preview", task.id, task.revision, anchor, minutes],
    enabled: valid,
    queryFn: async ({ signal }) =>
      (
        await api.GET("/api/reminders/preview/{id}", {
          params: { path: { id: task.id }, query: { anchor, minutes: String(minutes) } },
          signal,
        })
      ).data!,
  });
  const p = query.data;
  if (!p) return query.error ? <small role="alert">{query.error.message}</small> : null;
  return (
    <small role="status">
      {p.at != null &&
        new Date(p.at).toLocaleString(undefined, {
          weekday: "short",
          hour: "numeric",
          minute: "2-digit",
          timeZone: p.timeZone,
          timeZoneName: "short",
        })}{" "}
      {p.note}
    </small>
  );
}
function ReminderOptions({ task, id, close }: { task: Task; id: string; close: () => void }) {
  const data = useQuery(notificationQuery);
  const [at, setAt] = useState("");
  const [anchor, setAnchor] = useState<"start" | "due">(
    task.reminder && task.reminder.anchor !== "at"
      ? task.reminder.anchor
      : task.due
        ? "due"
        : "start",
  );
  const [minutes, setMinutes] = useState(
    task.reminder && task.reminder.anchor !== "at" ? task.reminder.minutes : 15,
  );
  const save = useSaveReminder(task, at, close);
  const rule = data.data?.rules.find((r) => r.taskId === task.id && r.enabled);
  return (
    <span
      id={id}
      role="group"
      aria-label="Item reminder"
      className="planning-popover"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
    >
      <strong>Remind me</strong>
      <DeliveryPreview task={task} anchor={anchor} minutes={minutes} />
      {rule?.deliveryNote && <small>{rule.deliveryNote}</small>}
      {rule?.nextAt && (
        <small>
          Next · {new Date(rule.nextAt).toLocaleString(undefined, { timeZoneName: "short" })}
        </small>
      )}
      <span className="actions">
        {[0, 15, 60].map((m) => (
          <button
            type="button"
            key={m}
            disabled={save.isPending}
            onClick={() => save.mutate({ anchor, minutes: m })}
          >
            {m ? m + " min before" : "At " + anchor}
          </button>
        ))}
      </span>
      <RelativeEditor
        task={task}
        anchor={anchor}
        minutes={minutes}
        setAnchor={setAnchor}
        setMinutes={setMinutes}
        busy={save.isPending}
        save={save.mutate}
        close={close}
      />

      {save.error && <small role="alert">{save.error.message}</small>}
      <button type="button" disabled={save.isPending} onClick={() => save.mutate("inherit")}>
        Use notification default
      </button>
      <details>
        <summary>At a specific time</summary>
        <label>
          {Intl.DateTimeFormat().resolvedOptions().timeZone}
          <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
        </label>
        <button
          type="button"
          disabled={!at || save.isPending}
          onClick={() => save.mutate("absolute")}
        >
          Add timed alert
        </button>
      </details>
    </span>
  );
}

function RelativeEditor({
  task,
  anchor,
  minutes,
  setAnchor,
  setMinutes,
  busy,
  save,
  close,
}: {
  task: Task;
  anchor: "start" | "due";
  minutes: number;
  setAnchor: (s: "start" | "due") => void;
  setMinutes: (n: number) => void;
  busy: boolean;
  save: (r: Task["reminder"]) => void;
  close: () => void;
}) {
  return (
    <details>
      <summary>Custom reminder</summary>
      <label>
        Before{" "}
        <select value={anchor} onChange={(e) => setAnchor(e.target.value as typeof anchor)}>
          <option value="start">Start</option>
          <option value="due">Deadline</option>
        </select>
      </label>
      <label>
        Minutes before{" "}
        <input
          type="number"
          min="0"
          max="43200"
          value={Number.isNaN(minutes) ? "" : minutes}
          onChange={(e) => setMinutes(e.target.valueAsNumber)}
        />
      </label>
      <small>
        {(anchor === "due" ? !task.due : !task.schedule && !task.workSessions?.length)
          ? "Waiting for a " + (anchor === "due" ? "deadline" : "start time")
          : "0 minutes alerts you at the selected time."}
      </small>
      <span className="actions">
        <button
          type="button"
          disabled={busy || !Number.isInteger(minutes) || minutes < 0 || minutes > 43200}
          onClick={() => save({ anchor, minutes })}
        >
          Set reminder
        </button>
        <button type="button" disabled={busy} onClick={() => save(null)}>
          Mute
        </button>
        <button type="button" onClick={close}>
          Close
        </button>
      </span>
    </details>
  );
}
