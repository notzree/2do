import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { habitDraft, habitPreview, type HabitDraft, type HabitPreview } from "@2do/api/planning";
import {
  ArrowRight,
  CalendarDays,
  Check,
  CornerDownLeft,
  Plus,
  Repeat2,
  SlidersHorizontal,
} from "lucide-react";
import { usePreferences } from "./preference-store.ts";
import { Modal } from "./modal.tsx";
import { PlannerDatePicker } from "./planner-date-picker.tsx";
import { plannerGoalsQuery } from "./planner-goal-query.ts";
import { refreshPlannerChange } from "./planner-cache.ts";
import { api } from "./query.ts";
import { Button } from "./ui/button.tsx";
import { TagPicker } from "./tag-picker.tsx";
import {
  chooseDays,
  clockLabel,
  dailyDays,
  firstOccurrence,
  frequencyUnits,
  HabitPreviewRequest,
  labeledDay,
  scheduleLabel,
  selectedDays,
  weekdays,
  workdays,
  type Frequency,
} from "./habit-model.ts";

type Rule = HabitDraft["recurrence"];
const presets = [
  { label: "Daily", days: dailyDays },
  { label: "Weekdays", days: workdays },
  { label: "Mon, Wed, Fri", days: [1, 3, 5] },
  { label: "Weekends", days: [6, 7] },
];

function HabitDays({
  rule,
  start,
  change,
}: {
  rule: Rule;
  start: string;
  change: (next: Rule) => void;
}) {
  const weekStart = usePreferences((prefs) => prefs.weekStart);
  const order = weekStart === 0 ? [7, 1, 2, 3, 4, 5, 6] : dailyDays;
  const selected = selectedDays(rule, start);
  const pressed = new Set(selected);
  return (
    <fieldset className="habit-days">
      <legend>Repeat</legend>
      <div className="habit-presets">
        {presets.map(({ label, days }) => (
          <Button
            key={label}
            variant="ghost"
            size="xs"
            aria-pressed={rule.interval === 1 && days.join() === selected.join()}
            onClick={() => change(chooseDays({ ...rule, interval: 1 }, days))}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="habit-weekdays">
        {order.map((day) => {
          const active = pressed.has(day);
          const next = active ? selected.filter((d) => d !== day) : [...selected, day];
          return (
            <button
              key={day}
              type="button"
              aria-pressed={active}
              aria-label={weekdays[day - 1]}
              onClick={() => change(chooseDays(rule, next))}
            >
              {weekdays[day - 1].slice(0, 3)}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

function HabitReminder({
  value,
  change,
}: {
  value: HabitDraft["reminder"];
  change: (value: HabitDraft["reminder"]) => void;
}) {
  const mode =
    value === undefined
      ? "default"
      : value === null
        ? "off"
        : "clock" in value
          ? "clock"
          : value.minutes === 0
            ? "start"
            : "lead";
  return (
    <div className="habit-pair">
      <label>
        Reminder
        <select
          value={mode}
          onChange={(e) => {
            const choice = e.target.value;
            change(
              choice === "default"
                ? undefined
                : choice === "off"
                  ? null
                  : choice === "clock"
                    ? { clock: "09:00" }
                    : { minutes: choice === "start" ? 0 : 15 },
            );
          }}
        >
          <option value="default">Use task default</option>
          <option value="off">Off</option>
          <option value="start">At start</option>
          <option value="lead">Before start</option>
          <option value="clock">At a time</option>
        </select>
      </label>
      {value && "clock" in value && (
        <label>
          Alert time
          <input
            type="time"
            value={value.clock}
            required
            onChange={(e) => change({ clock: e.target.value })}
          />
        </label>
      )}
      {value && "minutes" in value && value.minutes !== 0 && (
        <label>
          Minutes before
          <input
            type="number"
            min={1}
            max={43200}
            required
            value={Number.isFinite(value.minutes) ? value.minutes : ""}
            onChange={(e) => change({ minutes: e.target.valueAsNumber })}
          />
        </label>
      )}
    </div>
  );
}

function HabitOptions({
  draft,
  change,
}: {
  draft: HabitDraft;
  change: (next: HabitDraft) => void;
}) {
  const goals = useQuery(plannerGoalsQuery);
  const rule = draft.recurrence;
  return (
    <div className="habit-options">
      <div className="habit-pair">
        <label>
          Every
          <input
            type="number"
            value={rule.interval || ""}
            min={1}
            max={366}
            required
            onChange={(e) =>
              change({
                ...draft,
                recurrence: { ...rule, interval: e.target.value ? e.target.valueAsNumber : 0 },
              })
            }
          />
        </label>
        <label>
          Unit
          <select
            value={rule.frequency}
            onChange={(e) => {
              const frequency = e.target.value as Frequency;
              change({ ...draft, recurrence: { ...rule, frequency, weekdays: undefined } });
            }}
          >
            {Object.entries(frequencyUnits).map(([value, unit]) => (
              <option key={value} value={value}>
                {unit}
                {rule.interval === 1 ? "" : "s"}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="habit-pair">
        <label>
          Duration in minutes
          <input
            type="number"
            min={1}
            max={1440}
            value={draft.durationMinutes ?? ""}
            placeholder={draft.clock ? "60" : "Optional"}
            onChange={(e) =>
              change({
                ...draft,
                durationMinutes: e.target.value ? Number(e.target.value) : undefined,
              })
            }
          />
        </label>
        <PlannerDatePicker
          label="Ends on"
          value={rule.until ?? ""}
          min={draft.start}
          onChange={(until) =>
            change({ ...draft, recurrence: { ...rule, until: until || undefined } })
          }
        />
      </div>
      <HabitReminder value={draft.reminder} change={(reminder) => change({ ...draft, reminder })} />
      <label>
        Supports a goal
        <select
          value={draft.supportsGoalId ?? ""}
          onChange={(e) => change({ ...draft, supportsGoalId: e.target.value || undefined })}
        >
          <option value="">No linked goal</option>
          {goals.data
            ?.filter((goal) => !goal.achieved)
            .map((goal) => (
              <option key={goal.id} value={goal.id}>
                {goal.title}
              </option>
            ))}
        </select>
      </label>
      {goals.error && <p role="alert">Couldn’t load goals. {goals.error.message}</p>}
      <TagPicker
        value={draft.tags ?? []}
        onChange={(tags) => change({ ...draft, tags: tags.length ? tags : undefined })}
      />
    </div>
  );
}

const previewNotes = {
  detected: "",
  choose: "Choose when you want to do this.",
  unsupported: "Review the schedule. Some details need a manual choice.",
  offline: "Automatic scheduling is unavailable. Choose your days below.",
};

function reminderLabel(value: NonNullable<HabitDraft["reminder"]>) {
  if ("clock" in value) return "at " + clockLabel(value.clock);
  return value.minutes === 0 ? "at start" : value.minutes + " min before";
}

function ScheduleReview({ draft }: { draft: HabitDraft }) {
  const first = firstOccurrence(draft);
  if (!first) return <p role="alert">Choose a start date and at least one day.</p>;
  if (!draft.recurrence.interval) return <p role="alert">Choose how often to repeat.</p>;
  if (draft.recurrence.until && first > draft.recurrence.until)
    return <p role="alert">Choose an end date on or after {labeledDay(first)}.</p>;
  const summary = [
    scheduleLabel(draft.recurrence),
    draft.clock && clockLabel(draft.clock),
    (draft.clock || draft.durationMinutes) && (draft.durationMinutes ?? 60) + " min",
  ]
    .filter(Boolean)
    .join(" · ");
  const reminder = draft.reminder;
  if (reminder && ("clock" in reminder ? !reminder.clock : !Number.isFinite(reminder.minutes)))
    return <p role="alert">Choose a reminder time or turn the reminder off.</p>;
  return (
    <div className="habit-review" aria-live="polite">
      <Repeat2 size={17} aria-hidden="true" />
      <div>
        <strong>{summary}</strong>
        <small>
          Starts {labeledDay(first)}
          {draft.recurrence.until && " · Ends " + labeledDay(draft.recurrence.until)}
        </small>
        {reminder && <small>Reminder {reminderLabel(reminder)}</small>}
      </div>
    </div>
  );
}

function useHabitSave(saved: () => void) {
  const [id] = useState(() => crypto.randomUUID());
  const client = useQueryClient();
  return useMutation({
    scope: { id: "planner-writes" },
    mutationFn: (body: HabitDraft) =>
      api.PUT("/api/planning/habits/{id}", { params: { path: { id } }, body }),
    onSuccess: async () => {
      await refreshPlannerChange(client, { kind: "create", id }, false);
      saved();
    },
  });
}

function showOptions(draft: HabitDraft) {
  return !!(
    draft.tags?.length ||
    draft.supportsGoalId ||
    draft.reminder ||
    draft.recurrence.interval > 1 ||
    draft.recurrence.until
  );
}

function HabitEditor({
  preview,
  close,
  saved,
}: {
  preview: HabitPreview;
  close: () => void;
  saved: () => void;
}) {
  const [edit, change] = useState<HabitDraft>();
  const draft = edit ?? preview.draft;
  const [open, expand] = useState<boolean>();
  const expanded = open ?? showOptions(preview.draft);
  const titleRef = useRef<HTMLInputElement>(null);
  useEffect(() => titleRef.current?.focus(), []);
  const save = useHabitSave(saved);
  const result = habitDraft.safeParse(draft);
  const first = firstOccurrence(draft);
  const valid =
    result.success && first && (!draft.recurrence.until || draft.recurrence.until >= first);
  return (
    <Modal title="New habit" className="habit-dialog" close={() => !save.isPending && close()}>
      <form
        className="habit-form"
        aria-busy={save.isPending}
        inert={save.isPending}
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && result.success && !save.isPending) save.mutate(result.data);
        }}
      >
        {previewNotes[preview.source] && (
          <p className="habit-note">{previewNotes[preview.source]}</p>
        )}
        <label>
          Activity
          <input
            required
            maxLength={240}
            ref={titleRef}
            placeholder="Practice LeetCode"
            value={draft.title}
            onChange={(e) => change({ ...draft, title: e.target.value })}
          />
        </label>
        <HabitDays
          rule={draft.recurrence}
          start={draft.start}
          change={(recurrence) => change({ ...draft, recurrence })}
        />
        <div className="habit-pair">
          <PlannerDatePicker
            label="Start on or after"
            value={draft.start}
            required
            onChange={(start) => change({ ...draft, start })}
          />
          <label>
            Time · optional
            <input
              type="time"
              value={draft.clock ?? ""}
              onChange={(e) => change({ ...draft, clock: e.target.value || undefined })}
            />
          </label>
        </div>
        <Button
          variant="ghost"
          className="habit-more"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          <SlidersHorizontal aria-hidden="true" /> Duration, reminders, goals &amp; tags
        </Button>
        {expanded && <HabitOptions draft={draft} change={change} />}
        <ScheduleReview draft={draft} />
        {!result.success && result.error.issues.some((issue) => issue.path[0] === "tags") && (
          <p role="alert">Choose up to 12 distinct tags, each at most 40 characters, without #.</p>
        )}
        {save.error && <p role="alert">{save.error.message}</p>}
        <div className="habit-dialog-actions">
          <Button variant="ghost" disabled={save.isPending} onClick={close}>
            Cancel
          </Button>
          <Button variant="default" type="submit" disabled={!valid || save.isPending}>
            <Check aria-hidden="true" />
            {save.isPending ? "Saving…" : "Create habit"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

type PreviewState =
  | { kind: "idle" | "pending" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; preview: HabitPreview };
function useHabitPreview(text: string, today: string, timeZone: string) {
  const [request] = useState(() => new HabitPreviewRequest());
  const [state, setState] = useState<PreviewState>({ kind: "idle" });
  useEffect(() => () => request.cancel(), [request]);
  function close() {
    request.cancel();
    setState({ kind: "idle" });
  }
  async function suggest() {
    setState({ kind: "pending" });
    try {
      const preview = await request.run(async (signal) => {
        const { data } = await api.POST("/api/planning/habits/preview", {
          body: { text, date: today, timeZone },
          signal,
        });
        return habitPreview.parse(data);
      });
      if (preview) setState({ kind: "ready", preview });
    } catch (error) {
      setState({
        kind: "failed",
        message: error instanceof Error ? error.message : "Couldn’t read this schedule.",
      });
    }
  }
  function manual() {
    request.cancel();
    setState({
      kind: "ready",
      preview: {
        draft: {
          title: text,
          start: today,
          recurrence: { frequency: "daily", interval: 1, timeZone },
        },
        source: "choose",
      },
    });
  }
  return { state, close, suggest, manual };
}

export function HabitComposer({
  today,
  timeZone,
  onSaved,
}: {
  today: string;
  timeZone: string;
  onSaved: () => void;
}) {
  const [text, setText] = useState("");
  const { state, close, suggest, manual } = useHabitPreview(text.trim(), today, timeZone);
  const pending = state.kind === "pending";
  return (
    <>
      <form
        className="habit-capture"
        aria-busy={pending}
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          if (text.trim()) void suggest();
          else manual();
        }}
      >
        <Plus size={17} aria-hidden="true" />
        <input
          value={text}
          aria-label="Describe a habit"
          maxLength={240}
          placeholder="Gym every Mon, Wed and Fri at 6 pm"
          onChange={(event) => {
            if (state.kind !== "idle") close();
            setText(event.target.value);
          }}
        />
        {text.trim() && (
          <Button
            size="icon"
            variant="ghost"
            aria-label="Choose a schedule manually"
            title="Choose a schedule manually"
            onClick={manual}
          >
            <CalendarDays aria-hidden="true" />
          </Button>
        )}
        <Button type="submit" variant="default" disabled={pending}>
          {pending ? "Reading…" : text.trim() ? "Review" : "New habit"}
          {text.trim() ? <CornerDownLeft aria-hidden="true" /> : <ArrowRight aria-hidden="true" />}
        </Button>
      </form>
      {state.kind === "failed" && (
        <p role="alert">
          {state.message} <Button onClick={manual}>Choose days</Button>
        </p>
      )}
      {state.kind === "ready" && (
        <HabitEditor
          preview={state.preview}
          close={close}
          saved={() => {
            setText("");
            close();
            onSaved();
          }}
        />
      )}
    </>
  );
}
