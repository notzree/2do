import { useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarDays, Check, ChevronDown, MessageSquarePlus, Plus, Trash2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { PlannerGoal } from "@2do/api/goals";
import { reportingDay } from "@2do/api/plugin-reports";
import { api } from "./query.ts";
import type { GoalMutation } from "./planner-goal-query.ts";
import { goalDate, type RecordedResult } from "./goal-model.ts";
import { PlannerDatePicker } from "./planner-date-picker.tsx";
import { Modal } from "./modal.tsx";
import { Button } from "./ui/button.tsx";
import "./goal-forms.css";

type Props = { goal: PlannerGoal; change: GoalMutation };

function CheckInForm({ goal, change, close }: Props & { close: () => void }) {
  const [note, setNote] = useState("");
  const [next, setNext] = useState(goal.nextCheckIn ?? "");
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { field.current?.focus(); }, []);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (change.isPending || !note.trim()) return;
    change.mutate({ action: "check-in", note: note.trim(), nextCheckIn: next || null }, { onSuccess: close });
  }
  return (
    <form className="goal-form goal-check-in" onSubmit={submit}>
      <textarea ref={field} aria-label="Progress note" rows={3} required maxLength={2000}
        placeholder="What changed since last time?" disabled={change.isPending}
        value={note} onChange={event => setNote(event.target.value)} onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }} />
      <details className="goal-dates" open={goal.nextCheckIn ? true : undefined}>
        <summary><CalendarDays size={15} /> Next check-in <ChevronDown size={14} /></summary>
        <PlannerDatePicker label="Next check-in date" value={next} onChange={setNext} disabled={change.isPending} />
      </details>
      {change.error && change.variables?.action === "check-in" && <p role="alert">{change.error.message}</p>}
      <footer className="goal-form-footer">
        <Button size="xs" variant="ghost" disabled={change.isPending} onClick={close}>Cancel</Button>
        <Button size="xs" type="submit" variant="default" disabled={change.isPending || !note.trim()}
          title="Save check-in (⌘ or Ctrl + Enter)">Save check-in</Button>
      </footer>
    </form>
  );
}

export function CheckIns({ goal, change }: Props) {
  const [writing, setWriting] = useState(false);
  const [all, setAll] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const latest = goal.checkIns.toReversed();
  const today = reportingDay(goal.timeZone);
  return (
    <section className="goal-notes" aria-label="Goal check-ins">
      <div className="goal-section-title">
        <h3>Check-ins</h3>
        <Button ref={trigger} variant="ghost" size="xs" aria-expanded={writing}
          disabled={change.isPending} onClick={() => { change.reset(); setWriting(!writing); }}>
          <MessageSquarePlus /> {writing ? "Close" : "Check in"}
        </Button>
      </div>
      {writing && <CheckInForm goal={goal} change={change} close={() => {
        setWriting(false);
        requestAnimationFrame(() => trigger.current?.focus());
      }} />}
      {latest.length ? <>
        <ol className="goal-note-list">
          {(all ? latest : latest.slice(0, 2)).map(entry => (
            <li key={entry.at}>
              <time dateTime={entry.at}>{goalDate(reportingDay(goal.timeZone, new Date(entry.at)), today)}</time>
              <p>{entry.note}</p>
            </li>
          ))}
        </ol>
        {latest.length > 2 && <Button size="xs" variant="ghost" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : "Show all " + latest.length + " check-ins"}
        </Button>}
      </> : !writing && <p className="goal-subtle">No check-ins yet.</p>}
    </section>
  );
}

export function ReviewProgress({ goal }: { goal: PlannerGoal }) {
  const [day, setDay] = useState("");
  const progress = useQuery({
    queryKey: ["planner", "reports", "goal-progress", goal.id, day],
    enabled: !!day,
    queryFn: async ({ signal }) => (await api.GET("/api/planner-goals/{id}/progress", {
      params: { path: { id: goal.id }, query: { day } }, signal,
    })).data ?? null,
  });
  return (
    <div className="goal-review-date">
      <PlannerDatePicker label="Review progress on" value={day} onChange={setDay} />
      {progress.error ? <p role="alert">{progress.error.message}</p> : day && (
        <p role="status">{progress.isPending ? "Loading progress…" : progress.data?.label ?? "No progress recorded"}</p>
      )}
    </div>
  );
}

function ResultForm({ goal, change, close }: Props & { close: () => void }) {
  const [source, setSource] = useState("");
  const [id] = useState(() => crypto.randomUUID());
  const prior = source ? goal.results?.find(entry => entry.taskId === source) : undefined;
  const today = reportingDay(goal.timeZone);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (change.isPending) return;
    const data = new FormData(event.currentTarget);
    change.mutate({ action: "record", entry: {
      id: source || id, taskId: source || null, value: Number(data.get("value")), day: String(data.get("day")),
    } }, { onSuccess: close });
  }
  return (
    <Modal title="Record result" className="goal-dialog" close={close}>
      <form className="goal-form" onSubmit={submit}>
        <p className="goal-subtle">{goal.title}</p>
        {goal.links.length > 0 && <label>Source
          <select value={source} onChange={event => setSource(event.target.value)}>
            <option value="">Personal measurement</option>
            {goal.links.map(link => <option key={link.taskId} value={link.taskId}>{link.title}</option>)}
          </select>
        </label>}
        {prior && <small>This task already has a result. Saving will correct it.</small>}
        <div key={prior?.id} className="goal-field-grid">
          <label>Result ({goal.measurement?.unit})
            <input name="value" type="number" step="any" defaultValue={prior?.value} required />
          </label>
          <PlannerDatePicker label="Observation day" name="day" defaultValue={prior?.day ?? today} required />
        </div>
        {change.error && <p role="alert">{change.error.message}</p>}
        <footer className="goal-form-footer">
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button type="submit" variant="default" disabled={change.isPending}>
            {prior ? "Update result" : "Record result"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

export function GoalResults({ goal, change }: Props) {
  const [editing, setEditing] = useState<RecordedResult | "record" | null>(null);
  const [all, setAll] = useState(false);
  const rule = goal.measurement;
  if (!rule) return null;
  const results = goal.results?.toReversed() ?? [];
  const today = reportingDay(goal.timeZone);
  const close = () => setEditing(null);
  const sources = new Map(goal.links.map(link => [link.taskId, link.title]));
  return (
    <section className="goal-results" aria-label="Measured results">
      <div className="goal-section-title">
        <h3>Results</h3>
        <Button size="xs" variant="ghost" disabled={change.isPending}
          onClick={() => { change.reset(); setEditing("record"); }}><Plus /> Record result</Button>
      </div>
      {!results.length && <p className="goal-subtle">No results recorded yet.</p>}
      <ul className="goal-result-list">
        {(all ? results : results.slice(0, 3)).map(entry => {
          const met = rule.comparison === "atLeast" ? entry.value >= rule.target : entry.value <= rule.target;
          return (
            <li key={entry.id}>
              <time dateTime={entry.day}>{goalDate(entry.day, today)}</time>
              <strong>{entry.value} {rule.unit}</strong>
              {met && entry.day <= today && <Check size={15} aria-label="Qualifying result" />}
              <span>{entry.taskId && sources.get(entry.taskId)}</span>
              <Button size="icon" variant="ghost" disabled={change.isPending}
                aria-label={"Remove result from " + entry.day} onClick={() => { change.reset(); setEditing(entry); }}>
                <Trash2 />
              </Button>
            </li>
          );
        })}
      </ul>
      {results.length > 3 && <Button size="xs" variant="ghost" onClick={() => setAll(!all)}>
        {all ? "Show fewer" : "Show all " + results.length + " results"}
      </Button>}
      {editing === "record" ? <ResultForm goal={goal} change={change} close={close} /> : editing && (
        <Modal alert title="Remove this result?" className="goal-dialog" close={close}>
          <p>{editing.value} {rule.unit} · {goalDate(editing.day, today)}</p>
          {change.error && <p role="alert">{change.error.message}</p>}
          <footer className="goal-form-footer">
            <Button onClick={close}>Cancel</Button>
            <Button variant="destructive" disabled={change.isPending}
              onClick={() => change.mutate({ action: "remove-result", id: editing.id }, { onSuccess: close })}>
              Remove result
            </Button>
          </footer>
        </Modal>
      )}
    </section>
  );
}
