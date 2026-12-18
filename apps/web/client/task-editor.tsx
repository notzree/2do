import { useState, type FormEvent } from "react";
import { kind, type Task, type Plan } from "@2do/api/plan";
import { Modal } from "./modal.tsx";
import { Button } from "./ui/button.tsx";
import { PlannerDatePicker } from "./planner-date-picker.tsx";
import { shiftDate, taskForm, prepareTaskEdit, type TaskForm } from "./task-edits.ts";
import type { Mutate } from "./use-plan.ts";

export function TaskEditor({
  task,
  plan,
  day,
  mutate,
  busy,
  close,
  error,
}: {
  task: Task;
  plan: Plan;
  day: string;
  mutate: Mutate;
  busy: boolean;
  close: () => void;
  error: string;
}) {
  const [draft, setDraft] = useState<{ base: Task; form: TaskForm }>();
  const [conflict, setConflict] = useState(false);
  const form = draft?.form ?? taskForm(task, day);
  const { title, type, date, start, end, taskKind, parent, duration } = form;
  function edit<K extends keyof TaskForm>(key: K, value: TaskForm[K]) {
    const next = { ...form, [key]: value };
    if (key === "date" && form.lastDay && form.date && value)
      next.lastDay = shiftDate(
        String(value),
        (Date.parse(form.lastDay) - Date.parse(form.date)) / 86400000,
      );
    setDraft({ base: draft?.base ?? task, form: next });
    setConflict(false);
  }
  const stale = draft && draft.base.revision !== task.revision;
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    const edit = prepareTaskEdit(draft.base, form, task);
    if (edit.status === "conflict") {
      setConflict(true);
      return;
    }
    if (edit.status === "unchanged" || (await mutate.updateTask(task.id, edit.patch))) {
      setDraft(undefined);
      setConflict(false);
      close();
    }
  }
  return (
    <Modal
      className="task-edit-dialog"
      title={task.kind === "event" ? "Edit event" : "Edit task"}
      close={close}
    >
      <form className="editor" onSubmit={save}>
        <fieldset className="task-editor-fields" disabled={busy}>
          <label>
            Title
            <input
              data-edit-title
              required
              maxLength={240}
              value={title}
              onChange={(e) => edit("title", e.target.value)}
            />
          </label>
          <div className="field-pair">
            <label>
              Kind
              <select
                value={taskKind}
                onChange={(e) => edit("taskKind", kind.parse(e.target.value))}
              >
                {kind.options.map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </label>
            <label>
              Effort in minutes
              <input
                type="number"
                min="1"
                max="525600"
                value={duration}
                onChange={(e) => edit("duration", e.target.value)}
              />
            </label>
          </div>
          {taskKind === "task" && (
            <label>
              Deadline event
              <select
                value={form.deadlineEventId}
                onChange={(e) => edit("deadlineEventId", e.target.value)}
              >
                <option value="">Own due date</option>
                {plan.tasks
                  .filter((t) => t.kind === "event" && (t.due || t.id === form.deadlineEventId))
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {!form.deadlineEventId && (
            <div className="field-pair">
              <PlannerDatePicker
                label="Due by"
                value={form.dueDay}
                placeholderDay={day}
                disabled={busy}
                onChange={(value) => edit("dueDay", value)}
              />
              <label>
                Due time (optional)
                <input
                  type="time"
                  disabled={!form.dueDay}
                  value={form.dueTime}
                  onChange={(e) => edit("dueTime", e.target.value)}
                />
              </label>
            </div>
          )}
          <label>
            Schedule
            <select value={type} onChange={(e) => edit("type", e.target.value as typeof type)}>
              <option value="none">Unscheduled</option>
              <option value="day">Anytime on a day</option>
              <option value="fixed">Fixed time</option>
              <option value="window">Flexible window</option>
            </select>
          </label>
          {type === "day" && (
            <div className="field-pair">
              <PlannerDatePicker
                label="First day"
                required
                disabled={busy}
                value={date}
                onChange={(value) => edit("date", value)}
              />
              <PlannerDatePicker
                label="Last day (optional)"
                min={date}
                disabled={busy}
                value={form.lastDay}
                onChange={(value) => edit("lastDay", value)}
              />
            </div>
          )}
          {(type === "fixed" || type === "window") && (
            <div className="field-pair">
              <PlannerDatePicker
                label="Start"
                withTime
                required
                disabled={busy}
                value={start}
                onChange={(value) => edit("start", value)}
              />
              <PlannerDatePicker
                label="End"
                withTime
                required
                disabled={busy}
                min={start}
                value={end}
                onChange={(value) => edit("end", value)}
              />
            </div>
          )}
          <label>
            Parent task
            <select value={parent} onChange={(e) => edit("parent", e.target.value)}>
              <option value="">Top level</option>
              {plan.tasks
                .filter((t) => t.id !== task.id)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
            </select>
          </label>
          <div className="actions">
            <Button type="submit" variant="default" disabled={busy || !draft || !title.trim()}>
              Save changes
            </Button>
            <Button onClick={close} disabled={busy}>
              Cancel
            </Button>
            {error && <small role="alert">{error}</small>}
            {stale && (
              <button
                type="button"
                onClick={() => {
                  setDraft(undefined);
                  setConflict(false);
                }}
              >
                Load latest task
              </button>
            )}
            {conflict && (
              <small role="alert">
                An edited field also changed elsewhere. Load the latest task to review it.
              </small>
            )}
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
