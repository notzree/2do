import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, ChevronDown } from "lucide-react";
import { plannerGoal, type GoalType, type GoalConfig, type PlannerGoal } from "@2do/api/goals";
import { api } from "./query.ts";
import { plannerGoalsQuery, saveGoalResponse } from "./planner-goal-query.ts";
import { goalEdit } from "./goal-model.ts";
import { Modal } from "./modal.tsx";
import { Button } from "./ui/button.tsx";
import { PlannerDatePicker } from "./planner-date-picker.tsx";
import { PlannerMonthPicker } from "./planner-month-picker.tsx";
import { useTaskPlugins } from "./task-plugin-api.ts";
import "./goal-forms.css";

function Criteria({ type, data }: { type: GoalType; data: GoalConfig }) {
  return (
    <div className="goal-field-grid">
      {type.fields.map(field => {
        const name = "field-" + field.key;
        const value = data[field.key] ?? "";
        if (field.kind === "month") return (
          <PlannerMonthPicker key={field.key} label={field.label} name={name} defaultValue={String(value)} />
        );
        return (
          <label key={field.key}>{field.label}
            {field.kind === "choice" ? (
              <select name={name} defaultValue={value} required>
                <option value="" disabled>Choose…</option>
                {field.options.map(option => <option key={option}>{option}</option>)}
              </select>
            ) : (
              <input name={name} type="number" min={field.min} step={field.integer ? 1 : "any"} required defaultValue={value} />
            )}
          </label>
        );
      })}
    </div>
  );
}

function MeasuredTarget({ goal }: { goal?: PlannerGoal }) {
  const rule = goal?.measurement;
  const locked = !!goal?.results?.length;
  return (
    <>
      <div className="goal-field-grid">
        <label>Compare each result
          <select name="comparison" defaultValue={rule?.comparison}>
            <option value="atLeast">At least</option>
            <option value="atMost">At most</option>
          </select>
        </label>
        <label>Target
          <input name="target" type="number" step="any" required defaultValue={rule?.target} />
        </label>
        <label>Unit
          <input name="unit" required maxLength={60} readOnly={locked} placeholder="e.g. minutes" defaultValue={rule?.unit} />
        </label>
        <label>Results needed
          <input name="samples" type="number" min="1" max="10000" required defaultValue={rule?.samples ?? 1} />
        </label>
      </div>
      {locked && <small>To change the unit or tracking method, remove the recorded results first.</small>}
    </>
  );
}

function TrackingMethod({ goal, types, selected, type, select }: {
  goal?: PlannerGoal;
  types: GoalType[];
  selected: string;
  type?: GoalType;
  select: (id: string) => void;
}) {
  const unavailable = selected !== "measurement" && !!selected && !type;
  const choices = [
    { id: "", label: "Check-ins", hint: "Mark the goal achieved when you’re ready." },
    { id: "measurement", label: "Number", hint: "Record a result each time you make progress." },
    ...(unavailable ? [{ id: selected, label: "Saved rule", hint: "The saved plugin rule is unavailable. Your dates and title are still editable." }] : []),
    ...(types.length ? [{ id: type?.id ?? types[0].id, label: "Plugin", hint: "Track activity recorded by a plugin." }] : []),
  ];
  return (
    <>
      <fieldset className="goal-method" disabled={!!goal?.results?.length}>
        <legend>Track progress with</legend>
        <div className="goal-choices">
          {choices.map(choice => <label key={choice.id}>
            <input type="radio" name="progress-rule" value={choice.id} checked={selected === choice.id}
              onChange={() => select(choice.id)} />
            <span>{choice.label}</span>
          </label>)}
        </div>
        <small>{choices.find(choice => choice.id === selected)?.hint}</small>
      </fieldset>
      {selected === "measurement" && <MeasuredTarget goal={goal} />}
      {type && <>
        <label>Activity rule
          <select value={type.id} onChange={event => select(event.target.value)}>
            {types.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </label>
        <Criteria key={type.id} type={type} data={goal?.subtype?.typeId === type.id ? goal.subtype.data : {}} />
      </>}
    </>
  );
}

type Props = {
  goal?: PlannerGoal;
  supportsTaskId?: string;
  onCreated?: (goal: PlannerGoal) => void;
  close: () => void;
};

export default function GoalForm({ goal, supportsTaskId, onCreated, close }: Props) {
  const title = useRef<HTMLInputElement>(null);
  useEffect(() => { title.current?.focus(); }, []);
  const [id] = useState(() => crypto.randomUUID());
  const [typeId, select] = useState(goal?.measurement ? "measurement" : goal?.subtype?.typeId ?? "");
  const { plugins, error, retry } = useTaskPlugins();
  const types = (plugins ?? []).filter(plugin => plugin.enabled).flatMap(plugin => plugin.goalSubtypes ?? []);
  const type = types.find(entry => entry.id === typeId);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: async (form: FormData) => {
      const change = goalEdit(form, typeId, type, goal);
      if (!change.title) throw new Error("Enter a goal name.");
      if (goal) {
        return plannerGoal.parse((await api.PATCH("/api/planner-goals/{id}", {
          params: { path: { id: goal.id } }, body: { revision: goal.revision, change },
        })).data);
      }
      const { title, targetDate, nextCheckIn, measurement, subtype } = change;
      return plannerGoal.parse((await api.POST("/api/planner-goals", {
        body: { id, title, targetDate, nextCheckIn, supportsTaskId,
          ...(measurement && { measurement }), ...(subtype && { subtype }) },
      })).data);
    },
    onSuccess: async updated => {
      await saveGoalResponse(client, updated);
      if (!goal) onCreated?.(updated);
      close();
    },
    onError: () => client.invalidateQueries({ queryKey: plannerGoalsQuery.queryKey }),
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!save.isPending) save.mutate(new FormData(event.currentTarget));
  }
  return (
    <Modal className="goal-dialog" title={goal ? "Edit goal" : "New goal"} close={close}>
      <form className="goal-form" onSubmit={submit}>
        <label>What do you want to achieve?
          <input className="goal-title-input" name="title" ref={title} maxLength={goal?.dailyMetric ? 120 : 240}
            required defaultValue={goal?.title} placeholder="e.g. Feel ready for interviews" />
        </label>
        {!goal?.dailyMetric && <TrackingMethod goal={goal} types={types} type={type} selected={typeId} select={select} />}
        {error && <p role="alert">{error} <Button size="xs" onClick={retry}>Retry</Button></p>}
        <details className="goal-dates" open={goal?.targetDate || goal?.nextCheckIn ? true : undefined}>
          <summary><CalendarDays size={16} /> Dates and check-ins <ChevronDown size={14} /></summary>
          <div className="goal-field-grid">
            <PlannerDatePicker label="Target date" name="targetDate" defaultValue={goal?.targetDate ?? ""} />
            <PlannerDatePicker label="Next check-in" name="nextCheckIn" defaultValue={goal?.nextCheckIn ?? ""} />
          </div>
        </details>
        {save.error && <p role="alert">{save.error.message}</p>}
        <footer className="goal-form-footer">
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="default" type="submit" disabled={save.isPending}>
            {save.isPending ? "Saving…" : goal ? "Save changes" : "Create goal"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
