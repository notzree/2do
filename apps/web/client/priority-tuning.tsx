import { useEffect, useId, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, Crosshair, Minus, RotateCcw, X } from "lucide-react";
import { Modal } from "./modal.tsx";
import { Button } from "./ui/button.tsx";
import {
  isPreferenceConflict, type Choice, type Feedback, type FeedbackState, type Tuning,
} from "./priority-tuning-query.ts";
import "./priority-tuning.css";

type Controls = {
  tuning: Tuning;
  send: (choice: Choice) => void;
  pending: boolean;
};

export function PriorityQuestion({ tuning, send, pending }: Controls) {
  const hint = useId();
  if (tuning.muted || !tuning.question) return null;
  const { left, right } = tuning.question;
  return (
    <fieldset className="priority-question" disabled={pending} aria-describedby={hint}>
      <legend>Which usually matters more when both fit?</legend>
      <div className="priority-answers">
        <Button size="xs" onClick={() => send({ action: "compare", answer: "left" })}>{left.label}</Button>
        <Button size="xs" onClick={() => send({ action: "compare", answer: "right" })}>{right.label}</Button>
        <Button size="xs" onClick={() => send({ action: "compare", answer: "equal" })}>Equal</Button>
        <Button size="xs" variant="ghost" title="Skip today without changing your preferences"
          onClick={() => send({ action: "compare", answer: "skip" })}>Skip</Button>
      </div>
      <small id={hint}>Your answer helps order future suggestions.</small>
    </fieldset>
  );
}

export function ActiveFocus({ tuning, send, pending }: Controls) {
  if (!tuning.focus) return null;
  return (
    <div className="priority-focus">
      <Crosshair size={14} aria-hidden="true" />
      <span>Today’s focus · <strong>{tuning.focus.label}</strong></span>
      <Button size="icon" variant="ghost" disabled={pending} title="Clear today’s focus"
        aria-label="Clear today’s focus" onClick={() => send({ action: "focus", id: null })}>
        <X />
      </Button>
    </div>
  );
}

function FocusPicker({ tuning, send, pending }: Controls) {
  const selectId = useId();
  const hint = useId();
  const { areas, focus } = tuning;
  const options = focus && !areas.some(area => area.id === focus.id) ? [focus, ...areas] : areas;
  return (
    <section>
      <div className="priority-tune-row">
        <label htmlFor={selectId}>Today’s focus</label>
        {focus && <Button size="xs" variant="ghost" disabled={pending}
          onClick={() => send({ action: "focus", id: null })}>Clear focus</Button>}
      </div>
      <div className="priority-focus-picker">
        <select id={selectId} value={focus?.id ?? ""} disabled={pending || !options.length}
          aria-describedby={hint} onChange={event => send({ action: "focus", id: event.target.value || null })}>
          <option value="">No focus</option>
          {options.map(area => <option key={area.id} value={area.id}>{area.label}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </div>
      <small id={hint}>{options.length
        ? "Applies until midnight without changing your learned preferences."
        : "Tag a task or link it to a goal to choose a focus."}</small>
    </section>
  );
}

function LearnedPreferences({ tuning, pending, reset }: Omit<Controls, "send"> & { reset: () => void }) {
  const learned = tuning.learned.toSorted((a, b) => b.weight - a.weight || a.label.localeCompare(b.label));
  return (
    <section>
      <div className="priority-tune-row">
        <h3>Learned preferences</h3>
        {learned.length > 0 && <Button variant="ghost" size="xs" disabled={pending} aria-haspopup="dialog"
          onClick={reset}><RotateCcw /> Reset</Button>}
      </div>
      {learned.length ? <>
        <small>How your answers affect the order of suggestions.</small>
        <ul className="priority-learned" aria-label="Learned preferences">
          {learned.map(area => {
            const Icon = area.weight > 0 ? ArrowUp : area.weight < 0 ? ArrowDown : Minus;
            return (
              <li key={area.id}>
                <span>{area.label}</span>
                <small>{area.answers} {area.answers === 1 ? "answer" : "answers"}</small>
                <span className="priority-direction">
                  <Icon size={13} aria-hidden="true" />
                  {area.weight > 0 ? "Higher" : area.weight < 0 ? "Lower" : "Neutral"}
                </span>
              </li>
            );
          })}
        </ul>
      </> : <small>No preferences learned yet. Your comparisons will appear here.</small>}
    </section>
  );
}

function successMessage(feedback: Feedback) {
  switch (feedback.action) {
    case "compare": return feedback.answer === "skip" ? "Skipped for today." : "Preference saved.";
    case "focus": return feedback.id === null ? "Today’s focus cleared." : "Today’s focus updated.";
    case "mute": return feedback.muted ? "Questions paused." : "Questions resumed.";
    case "reset": return "Learned preferences reset.";
  }
}

export function FeedbackNotice({ feedback }: { feedback: FeedbackState }) {
  const { isSuccess, reset } = feedback;
  useEffect(() => {
    if (!isSuccess) return;
    const id = window.setTimeout(reset, 3000);
    return () => window.clearTimeout(id);
  }, [isSuccess, reset]);
  if (feedback.error) return (
    <p role="alert" className="priority-feedback">
      {isPreferenceConflict(feedback.error)
        ? "Priorities changed. Review the latest choices and try again."
        : feedback.error.message}
    </p>
  );
  return <p role="status" className="priority-feedback">
    {feedback.isPending ? "Saving…" : feedback.isSuccess && successMessage(feedback.variables)}
  </p>;
}

export function PriorityTuningDialog({ tuning, feedback, send, close }: Omit<Controls, "pending"> & {
  feedback: FeedbackState;
  close: () => void;
}) {
  const [confirming, confirm] = useState<number>();
  const pending = feedback.isPending;
  return (
    <Modal title="Tune priorities" className="priority-tune-dialog" close={close}>
      <FocusPicker tuning={tuning} send={send} pending={pending} />
      <section className="priority-question-toggle">
        <div>
          <h3>Preference questions</h3>
          <small>{tuning.muted ? "Paused. Saved preferences still apply." : "Answer or skip once to hide questions for the day."}</small>
        </div>
        <Button size="xs" disabled={pending}
          onClick={() => send({ action: "mute", muted: !tuning.muted })}>
          {tuning.muted ? "Resume" : "Pause"}
        </Button>
      </section>
      <LearnedPreferences tuning={tuning} pending={pending} reset={() => confirm(tuning.revision)} />
      <FeedbackNotice feedback={feedback} />
      {confirming === tuning.revision && (
        <Modal alert title="Reset learned preferences?" className="priority-reset-dialog" close={() => confirm(undefined)}>
          <p>This clears the ranking preferences learned from your answers.</p>
          <div className="actions">
            <Button onClick={() => confirm(undefined)}>Cancel</Button>
            <Button variant="destructive" disabled={pending} onClick={() => {
              confirm(undefined);
              send({ action: "reset" });
            }}>Reset preferences</Button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
