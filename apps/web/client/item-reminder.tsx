import {
  createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState, type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { Bell, BellOff, BellRing, Check } from "lucide-react";
import type { Task } from "@2do/api/plan";
import type { ReminderIndicator } from "@2do/api/planning";
import { Button } from "./ui/button.tsx";
import { groupReminders, notificationQuery, reminderIndicators, reminderStatus } from "./reminder-display.ts";
import "./item-reminder.css";

const ReminderDialog = lazy(() => import("./reminder-dialog.tsx"));
const activeReminders = createContext<ReadonlyMap<string, ReminderIndicator>>(new Map());
const openReminder = createContext<(task: Task) => void>(() => {});
export const useOpenReminder = () => useContext(openReminder);

function ReminderFeedback({ message, clear }: { message: string; clear: () => void }) {
  useEffect(() => {
    const timeout = window.setTimeout(clear, 3200);
    return () => window.clearTimeout(timeout);
  }, [clear]);
  return <div className="reminder-feedback" role="status"><Check size={15} /> {message}</div>;
}

export function NotebookReminderStatus({ active, children, tasks, settings, indicators, focusedTaskId }: {
  active: boolean;
  children: ReactNode;
  tasks?: Task[];
  settings: () => void;
  indicators?: readonly ReminderIndicator[];
  focusedTaskId?: string;
}) {
  const [target, show] = useState<Task | null>(null);
  // Week already has row indicators. Fetch only one item when its picker or
  // focus page opens. Month reuses its existing collection of visible alerts.
  const requestedTask = indicators || focusedTaskId ? target?.id ?? focusedTaskId : undefined;
  const { data, error, refetch } = useQuery({
    ...notificationQuery(requestedTask), enabled: active && (!indicators || !!target),
  });
  const items = useMemo(() => groupReminders(data?.rules ?? []), [data]);
  const status = useMemo(() => indicators
    ? new Map(indicators.map(row => [row.taskId, row]))
    : reminderIndicators(items), [indicators, items]);
  const [feedback, setFeedback] = useState("");
  const clearFeedback = useCallback(() => setFeedback(""), []);
  useEffect(() => {
    if (!target) return;
    const dismiss = () => show(null);
    window.addEventListener("popstate", dismiss);
    return () => window.removeEventListener("popstate", dismiss);
  }, [target]);
  const task = target && (tasks?.find(item => item.id === target.id) ?? target);
  return (
    <openReminder.Provider value={show}>
      <activeReminders.Provider value={status}>{children}</activeReminders.Provider>
      {task && active && (
        <Suspense fallback={<div role="status" className="reminder-feedback">Opening reminders…</div>}>
          <ReminderDialog key={task.id} task={task} rules={items.get(task.id) ?? []}
            settings={data?.settings} error={error?.message} retry={() => void refetch()}
            close={() => show(null)} preferences={() => { show(null); settings(); }}
            saved={message => { show(current => current === target ? null : current); setFeedback(message); }} />
        </Suspense>
      )}
      {feedback && <ReminderFeedback key={feedback} message={feedback} clear={clearFeedback} />}
    </openReminder.Provider>
  );
}

export function ReminderPicker({ task, label }: { task: Task; label?: string }) {
  const show = useOpenReminder();
  const { active, muted, label: configured, next } = reminderStatus(task, useContext(activeReminders).get(task.id));
  const Icon = muted ? BellOff : active ? BellRing : Bell;
  return (
    <span className="planning-reminder" contentEditable={false}>
      <Button size={label ? "xs" : "icon"} variant={label ? "outline" : "ghost"}
        data-active={active || undefined} data-reminder-trigger={task.id}
        aria-haspopup="dialog" title={(next ? "Reminder · " + next : "Remind me") + " (r)"}
        aria-label={"Remind me about " + task.title + (next ? " · " + next : "")}
        onClick={() => show(task)}>
        <Icon size={15} aria-hidden="true" />
        {label && (configured || label)}
      </Button>
    </span>
  );
}
