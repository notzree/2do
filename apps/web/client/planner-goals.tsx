import { SuggestedInput } from "./suggested-input.tsx";
import { useState, useSyncExternalStore, type ReactNode, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  plannerGoal,
  type PlannerGoal,
  type GoalChange,
  type GoalType,
  type GoalConfig,
} from "@2do/api/goals";
import { dayKey } from "./calendar.ts";
import { plan } from "@2do/api/plan";
import { plannerGoalsQuery } from "./planner-goal-query.ts";
import { api, planKey } from "./query.ts";
import { useTaskPlugins } from "./task-plugin-api.ts";
import { Modal } from "./modal.tsx";
import { CalendarDays, Check, ChevronRight, Circle, Flag, ListChecks, Plus, Target } from "lucide-react";
import { InspectorSection } from "./inspector-section.tsx";
import { PlannerDatePicker } from "./planner-date-picker.tsx";
import { PlannerMonthPicker } from "./planner-month-picker.tsx";

function useGoalChange(goal: PlannerGoal) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (change: GoalChange) =>
      plannerGoal.parse(
        (
          await api.PATCH("/api/planner-goals/{id}", {
            params: { path: { id: goal.id } },
            body: { revision: goal.revision, change },
          })
        ).data,
      ),
    onSuccess: (updated) =>
      client.setQueryData(plannerGoalsQuery.queryKey, (old: PlannerGoal[] | undefined) =>
        old?.map((g) => (g.id === updated.id ? updated : g)),
      ),
    onSettled: () => client.invalidateQueries({ queryKey: ["planner", "reports"] }),
  });
}
function Criteria({ type, data }: { type: GoalType; data: GoalConfig }) {
  return (
    <>
      {type.fields.map((f) => f.kind === "month" ? (
        <PlannerMonthPicker key={f.key} label={f.label} name={"field-" + f.key} defaultValue={String(data[f.key] ?? "")} />
      ) : (
        <label key={f.key}>
          {f.label}
          {f.kind === "choice" ? (
            <SuggestedInput options={f.options} name={"field-" + f.key} defaultValue={data[f.key] ?? ""} required />
          ) : (
            <input
              name={"field-" + f.key}
              required
              defaultValue={data[f.key] ?? ""}
              type="number"
              min={f.min}
              step={f.integer ? undefined : "any"}
            />
          )}
        </label>
      ))}
    </>
  );
}
function GoalRulePicker({ types, selected: typeId, select }: {
  types: GoalType[]; selected: string; select: (id: string) => void;
}) {
  const type = types.find(t => t.id === typeId);
  return (<fieldset className="goal-rules">
          <legend>How will you track progress?</legend>
          {[
            {id: "", label: "Personal judgment", detail: "Check in and mark it achieved when you’re ready."},
            {id: "measurement", label: "Measured target", detail: "Record results against a number you choose."},
            ...(types.length ? [{ id: type?.id ?? types[0].id, label: "Plugin activity", detail: "Use activity recorded by an enabled plugin." }] : []),
            ...(typeId && typeId !== "measurement" && !type ? [{id: typeId, label: typeId + " (unavailable)", detail: ""}] : []),
          ].map(rule => <label key={rule.id} className="goal-rule">
            <input type="radio" name="progress-rule" value={rule.id} checked={typeId === rule.id} onChange={() => select(rule.id)} />
            <span><strong>{rule.label}</strong>{rule.detail && <small>{rule.detail}</small>}</span>
          </label>)}
          {type && <label className="goal-plugin-rule">Activity rule
            <SuggestedInput options={types.map(t => t.label)} defaultValue={type.label} required
              onChange={e => {
                const match = types.find(t => t.label === e.target.value);
                if (match) select(match.id);
              }} />
          </label>}
        </fieldset>);
}

function GoalForm({
  goal,
  types,
  supportsTaskId,
  onCreated,
  close,
}: {
  goal?: PlannerGoal;
  types: GoalType[];
  supportsTaskId?: string;
  onCreated?: () => void;
  close: () => void;
}) {
  const [id] = useState(() => crypto.randomUUID());
  const [typeId, select] = useState(goal?.measurement ? "measurement" : goal?.subtype?.typeId ?? "");
  const type = types.find((t) => t.id === typeId);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: async (form: FormData) => {
      const title = String(form.get("title")).trim(),
        targetDate = String(form.get("targetDate") ?? "") || null,
        nextCheckIn = String(form.get("nextCheckIn") ?? "") || null;
      const data: GoalConfig = {};
      for (const f of type?.fields ?? [])
        data[f.key] =
          f.kind === "number"
            ? Number(form.get("field-" + f.key))
            : String(form.get("field-" + f.key));
      const subtype = type ? { typeId: type.id, version: type.version, data } : null;
      const measurement = typeId === "measurement" ? {
        unit: String(form.get("unit")).trim(),
        target: Number(form.get("target")),
        samples: Number(form.get("samples")),
        comparison: form.get("comparison") === "atMost" ? "atMost" as const : "atLeast" as const,
      } : null;
      if (goal)
        return api.PATCH("/api/planner-goals/{id}", {
          params: { path: { id: goal.id } },
          body: {
            revision: goal.revision,
            change: {
              action: "edit",
              title,
              targetDate,
              nextCheckIn,
              ...((type || !typeId || measurement) && { subtype, measurement }),
            },
          },
        });
      return api.POST("/api/planner-goals", {
        body: { id, title, targetDate, nextCheckIn, supportsTaskId, ...(measurement && {measurement}), ...(subtype && { subtype }) },
      });
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["planner", "reports"] });
      if (!goal) onCreated?.();
      close();
    },
    onError: () => client.invalidateQueries({ queryKey: plannerGoalsQuery.queryKey }),
  });
  return (
    <Modal className="goal-dialog" title={goal ? "Edit goal" : "New goal"} close={close}>
      <form
        className="report-form goal-composer"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(new FormData(e.currentTarget));
        }}
      >
        <label className="goal-title-field">
          What do you want to achieve?
          <input
            name="title"
            maxLength={goal?.dailyMetric ? 120 : 240}
            required
            defaultValue={goal?.title}
            placeholder="e.g. Feel ready for interviews"
          />
        </label>
        {!goal?.dailyMetric && <GoalRulePicker types={types} selected={typeId} select={select} />}
        {typeId === "measurement" && <>
          <label>Unit<input name="unit" required maxLength={60} placeholder="%, minutes, kg…" defaultValue={goal?.measurement?.unit} /></label>
          <div className="report-toolbar">
            <label>Comparison<select name="comparison" defaultValue={goal?.measurement?.comparison}>
              <option value="atLeast">At least</option><option value="atMost">At most</option>
            </select></label>
            <label>Target<input name="target" type="number" step="any" required defaultValue={goal?.measurement?.target} /></label>
            <label>Qualifying results needed<input name="samples" type="number" min="1" max="10000" required defaultValue={goal?.measurement?.samples ?? 1} /></label>
          </div>
        </>}
        {type && (
          <Criteria
            key={type.id}
            type={type}
            data={goal?.subtype?.typeId === type.id ? goal.subtype.data : {}}
          />
        )}
        <details className="goal-dates" open={goal?.targetDate || goal?.nextCheckIn ? true : undefined}>
          <summary><CalendarDays size={16} /> Dates and check-ins</summary>
          <div className="report-toolbar">
            <PlannerDatePicker label="Target date" name="targetDate" defaultValue={goal?.targetDate ?? ""} />
            <PlannerDatePicker label="Next check-in" name="nextCheckIn" defaultValue={goal?.nextCheckIn ?? ""} />
          </div>
        </details>
        {save.error && (
          <p className="error" role="alert">
            {save.error.message}
          </p>
        )}
        <footer className="goal-form-footer">
          <button type="button" className="plain" onClick={close}>Cancel</button>
          <button type="submit" className="primary" disabled={save.isPending}>{save.isPending ? "Saving…" : goal ? "Save changes" : "Create goal"}</button>
        </footer>
      </form>
    </Modal>
  );
}
function GoalInspector({ goal, edit }: { goal: PlannerGoal; edit: () => void }) {
  const change = useGoalChange(goal);
  const tasks = useQuery({
    queryKey: planKey,
    queryFn: async ({ signal }) => plan.parse((await api.GET("/api/tasks", { signal })).data),
  });
  const client = useQueryClient();
  const [newTitle, setNewTitle] = useState("");
  const createLinked = useMutation({
    mutationFn: (title: string) => api.POST("/api/tasks", {body: {title, supportsGoalId: goal.id}}),
    onSuccess: async () => {
      setNewTitle("");
      await Promise.all([client.invalidateQueries({queryKey: planKey}), client.invalidateQueries({queryKey: plannerGoalsQuery.queryKey})]);
    },
  });
  const [note, setNote] = useState("");
  const [reviewDay, setReviewDay] = useState("");
  const progress = useQuery({
    queryKey: ["planner", "reports", "goal-progress", goal.id, reviewDay],
    enabled: !!reviewDay,
    queryFn: async ({ signal }) =>
      (
        await api.GET("/api/planner-goals/{id}/progress", {
          params: { path: { id: goal.id }, query: { day: reviewDay } },
          signal,
        })
      ).data ?? null,
  });
  function link(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    change.mutate({
      action: "link",
      taskId: String(f.get("task")),
      role: f.get("role") === "satisfies" ? "satisfies" : "contributes",
    });
  }
  return (
    <div className="goal-detail">
      <div className="report-toolbar">
        <button onClick={edit}>Edit goal</button>
        {goal.classification === "failed" && <button disabled={change.isPending}
          onClick={() => change.mutate({action:"retry-classification"})}>Retry classification</button>}
        {(goal.manualAchievement || !goal.achieved) && (
          <button
            disabled={change.isPending}
            onClick={() =>
              change.mutate({ action: "achievement", achieved: !goal.manualAchievement })
            }
          >
            {goal.manualAchievement ? "Reopen goal" : "Mark achieved"}
          </button>
        )}
      </div>
      {(goal.subtype || goal.dailyMetric || goal.measurement) && (
        <PlannerDatePicker label="Review progress on" value={reviewDay} onChange={setReviewDay} />
      )}
      {reviewDay && (
        <p>
          {progress.error?.message ??
            progress.data?.label ??
            (progress.isPending ? "Loading progress…" : "No rule data available")}
        </p>
      )}
      {goal.measurement && <GoalResults goal={goal} />}
      <h3>Supporting tasks</h3>
      <form className="report-toolbar" onSubmit={e => { e.preventDefault(); createLinked.mutate(newTitle.trim()); }}>
        <input aria-label="New supporting task" maxLength={240} placeholder="New task…" value={newTitle} onChange={e => setNewTitle(e.target.value)} required />
        <button type="submit" disabled={!newTitle.trim() || createLinked.isPending}>Add task</button>
      </form>
      {createLinked.error && <p role="alert">{createLinked.error.message}</p>}
      <ul>
        {goal.links.map((l) => (
          <li key={l.taskId}>
            {l.completed ? "✓ " : ""}
            {l.title} · {l.role === "satisfies" ? "Completes goal" : "Contributes"}{" "}
            <button
              disabled={change.isPending}
              aria-label={"Unlink " + l.title}
              onClick={() => change.mutate({ action: "link", taskId: l.taskId, role: null })}
            >
              Unlink
            </button>
          </li>
        ))}
      </ul>
      {tasks.data?.tasks.length ? (
        <form onSubmit={link} className="report-toolbar">
          <select name="task" aria-label="Task to link" required defaultValue="">
            <option value="">Choose a task</option>
            {tasks.data.tasks.filter(t => t.kind === "task").map((t) => (
              <option value={t.id} key={t.id}>
                {t.title}
              </option>
            ))}
          </select>
          <select name="role" aria-label="Link role">
            <option value="contributes">Contributes</option>
            <option value="satisfies">Completes goal</option>
          </select>
          <button type="submit" disabled={change.isPending}>Save link</button>
        </form>
      ) : (
        <p>{tasks.error?.message ?? "Capture a task to link it here."}</p>
      )}
      <h3>Check-ins</h3>
      {goal.checkIns.map((c, i) => (
        <p key={i}>
          <time dateTime={c.at}>{new Date(c.at).toLocaleDateString()}</time> · {c.note}
        </p>
      ))}
      <form
        className="report-form"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          change.mutate(
            { action: "check-in", note, nextCheckIn: String(f.get("next") ?? "") || null },
            { onSuccess: () => setNote("") },
          );
        }}
      >
        <label>
          Progress note
          <textarea
            required
            maxLength={2000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <PlannerDatePicker key={goal.nextCheckIn} label="Next check-in" name="next" defaultValue={goal.nextCheckIn ?? ""} />
        <button type="submit" disabled={change.isPending}>Record check-in</button>
      </form>
      {change.error && (
        <p role="alert" className="error">
          {change.error.message}
        </p>
      )}
    </div>
  );
}
function GoalResults({goal}: {goal: PlannerGoal}) {
  const change = useGoalChange(goal);
  const rule = goal.measurement!;
  return <>
    <h3>Results</h3>
    {goal.results?.map(entry => <p key={entry.id}>
      {entry.day} · {entry.value} {rule.unit} {goal.links.find(l => l.taskId === entry.taskId)?.title}
      {" "}<button disabled={change.isPending} aria-label={`Remove result from ${entry.day}`}
        onClick={() => change.mutate({action: "remove-result", id: entry.id})}>Remove</button>
    </p>)}
    <form className="report-form" onSubmit={e => {
      e.preventDefault();
      const form = e.currentTarget;
      const data = new FormData(form);
      const taskId = String(data.get("source") || "") || null;
      change.mutate({action: "record", entry: {id: taskId ?? crypto.randomUUID(), taskId,
        value: Number(data.get("value")), day: String(data.get("day"))}}, {onSuccess: () => form.reset()});
    }}>
      <label>Result ({rule.unit})<input name="value" type="number" step="any" required /></label>
      <PlannerDatePicker label="Observation day" name="day" defaultValue={dayKey(new Date())} required />
      <label>Source<select name="source"><option value="">Personal measurement</option>
        {goal.links.map(l => <option key={l.taskId} value={l.taskId}>{l.title}</option>)}
      </select></label>
      <button type="submit" disabled={change.isPending}>Record result</button>
      {change.error && <p role="alert">{change.error.message}</p>}
    </form>
  </>;
}
const goalViews = { Active: "active", Achieved: "achieved", "Daily targets": "daily-targets" } as const;
const goalTabs = Object.keys(goalViews) as (keyof typeof goalViews)[];
function readGoalTab() {
  return goalTabs.find(tab => "#" + goalViews[tab] === location.hash) ?? "Active";
}
function subscribeGoalTab(notify: () => void) {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
}

export function PlannerGoalPanel({ dailyTargets }: {dailyTargets: ReactNode}) {
  const goals = useQuery(plannerGoalsQuery);
  const { plugins } = useTaskPlugins();
  const types = (plugins ?? []).filter(p => p.enabled).flatMap(p => p.goalSubtypes ?? []);
  const [editing, setEditing] = useState<PlannerGoal | "new" | null>(null);
  const [expanded, setExpanded] = useState("");
  const tab = useSyncExternalStore(subscribeGoalTab, readGoalTab, () => "Active");
  const visible = goals.data?.filter(goal => goal.achieved === (tab === "Achieved"));
  return (
    <section className="planner-goals">
      <header className="goals-heading"><h1>Goals</h1>
        <button className="primary" onClick={() => setEditing("new")}><Plus size={16} /> New goal</button>
      </header>
      <nav className="goals-tabs" aria-label="Goal views">
        {goalTabs.map(name =>
          <button key={name} aria-pressed={tab === name} onClick={() => { location.hash = goalViews[name]; }}>{name}</button>)}
      </nav>
      {tab === "Daily targets" ? dailyTargets : <>
        {goals.error && <p className="error" role="alert">{goals.error.message} <button onClick={() => goals.refetch()}>Retry</button></p>}
        {goals.isPending && <p role="status">Loading goals…</p>}
        {visible?.length === 0 && <div className="goals-empty"><Flag size={26} />
          <h2>{tab === "Active" ? "No active goals yet" : "No achieved goals yet"}</h2>
          <p>{tab === "Active" ? "Create a goal to track an outcome you care about." : "Goals you complete will appear here."}</p>
        </div>}
        {visible?.map(g => (
          <article key={g.id} className="goal-entry">
            <button className="goal-summary" aria-expanded={expanded === g.id}
              onClick={() => setExpanded(expanded === g.id ? "" : g.id)}>
              <span className="goal-symbol">{g.achieved ? <Check size={17} /> : <Target size={17} />}</span>
              <span className="goal-summary-copy"><strong>{g.title}</strong>
                <span>{g.progress?.label ?? (g.subtype ? "Enable the plugin to see progress" : g.dailyMetric ? "Daily target" : g.measurement ? "Measured target" : "Personal judgment")}</span>
              </span><ChevronRight size={16} className="goal-chevron" />
            </button>
            {(g.targetDate || g.nextCheckIn || g.links.length > 0) && <div className="goal-meta">
              {g.nextCheckIn && <span><Circle size={12} /> Check in {g.nextCheckIn}</span>}
              {g.targetDate && <span><CalendarDays size={13} /> Due {g.targetDate}</span>}
              {g.links.length > 0 && <span><ListChecks size={14}/>{g.links.filter(link => link.completed).length}/{g.links.length} tasks</span>}
            </div>}
            {expanded === g.id && <GoalInspector goal={g} edit={() => setEditing(g)} />}
          </article>
        ))}
      </>}
      {editing && (
        <GoalForm
          goal={editing === "new" ? undefined : editing}
          types={types}
          onCreated={() => { location.hash = goalViews.Active; }}
          close={() => setEditing(null)}
        />
      )}
    </section>
  );
}

export function GoalReference({ id }: { id: string }) {
  const query = useQuery(plannerGoalsQuery),
    { plugins } = useTaskPlugins();
  const goal = query.data?.find((g) => g.id === id);
  const [mode, setMode] = useState<"closed" | "view" | "edit">("closed");
  return (
    <>
      <button disabled={!goal} onClick={() => setMode("view")}>
        {goal?.achieved ? "✓ " : ""}
        {goal?.title ?? "Saving goal…"}
      </button>
      {goal && mode === "view" && (
        <Modal title={goal.title} close={() => setMode("closed")}>
          <p>{goal.progress?.label ?? (goal.achieved ? "Achieved" : "Active")}</p>
          <GoalInspector goal={goal} edit={() => setMode("edit")} />
        </Modal>
      )}
      {goal && mode === "edit" && (
        <GoalForm
          goal={goal}
          types={(plugins ?? []).filter((p) => p.enabled).flatMap((p) => p.goalSubtypes ?? [])}
          close={() => setMode("view")}
        />
      )}
    </>
  );
}

export function TaskGoalLinks({ taskId }: { taskId: string }) {
  const [opened, open] = useState(false),
    [id, select] = useState("");
  const goals = useQuery({ ...plannerGoalsQuery, enabled: opened });
  const [creating, setCreating] = useState(false);
  const {plugins} = useTaskPlugins();
  const chosen = goals.data?.find((g) => g.id === id);
  const linked = (goals.data ?? []).flatMap(goal => {
    const link = goal.links.find(link => link.taskId === taskId);
    return link ? [{ goal, role: link.role }] : [];
  });
  return (
    <InspectorSection title="Supports goal" icon={Target} count={linked.length} onToggle={open}>
      {goals.error && <p role="alert">{goals.error.message}</p>}
      {linked.length > 0 && <ul className="inspector-goal-links">
        {linked.map(({ goal, role }) => <li key={goal.id}>
          <span>{goal.title}</span><small>{role === "satisfies" ? "Completes goal" : "Contributes"}</small>
        </li>)}
      </ul>}
      <label className="inspector-goal-picker">
        Goal
        <select value={id} onChange={(e) => select(e.target.value)}>
          <option value="">Choose a goal</option>
          {goals.data?.map((g) => (
            <option key={g.id} value={g.id}>
              {g.title}
            </option>
          ))}
        </select>
      </label>
      <button onClick={() => setCreating(true)}>New goal</button>
      {creating && <GoalForm types={(plugins ?? []).filter(p => p.enabled).flatMap(p => p.goalSubtypes ?? [])}
        supportsTaskId={taskId} close={() => setCreating(false)} />}
      {chosen && <TaskLinkActions goal={chosen} taskId={taskId} />}
    </InspectorSection>
  );
}
function TaskLinkActions({ goal, taskId }: { goal: PlannerGoal; taskId: string }) {
  const change = useGoalChange(goal),
    link = goal.links.find((l) => l.taskId === taskId);
  return (
    <div className="inspector-goal-actions">
      {(["contributes", "satisfies"] as const).map((role) => (
        <button
          key={role}
          disabled={change.isPending || link?.role === role}
          aria-pressed={link?.role === role}
          onClick={() => change.mutate({ action: "link", role, taskId })}
        >
          {role === "contributes" ? "Contributes" : "Completes goal"}
        </button>
      ))}
      {link && (
        <button
          disabled={change.isPending}
          onClick={() => change.mutate({ action: "link", role: null, taskId })}
        >
          Unlink
        </button>
      )}
      {change.error && <p role="alert">{change.error.message}</p>}
    </div>
  );
}
