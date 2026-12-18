import { lazy, Suspense, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, CheckCircle2, ChevronRight, Flag, Link2, Plus, Target } from "lucide-react";
import { linkRole, type PlannerGoal } from "@2do/api/goals";
import { reportingDay } from "@2do/api/plugin-reports";
import { goalDate, goalMeter, goalStatus } from "./goal-model.ts";
import { GoalLinkRow, type Inspect } from "./goal-tasks.tsx";
import { plannerGoalsQuery, useGoalChange } from "./planner-goal-query.ts";
import { InspectorSection } from "./inspector-section.tsx";
import { Modal } from "./modal.tsx";
import { Button } from "./ui/button.tsx";
import "./planner-goals.css";

const GoalInspector = lazy(() => import("./goal-inspector.tsx"));
const GoalForm = lazy(() => import("./goal-form.tsx"));
const goalViews = { Active: "active", Achieved: "achieved", "Daily targets": "daily-targets" } as const;
const goalTabs = Object.keys(goalViews) as (keyof typeof goalViews)[];
function readGoalTab() {
  return goalTabs.find(tab => "#" + goalViews[tab] === location.hash) ?? "Active";
}
function subscribeGoalTab(notify: () => void) {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
}

function GoalSummary({ goal }: { goal: PlannerGoal }) {
  const today = reportingDay(goal.timeZone);
  const meter = goalMeter(goal, today);
  const Icon = goal.achieved ? CheckCircle2 : Target;
  const rule = goal.measurement;
  const detail = rule && !goal.manualAchievement
    ? (rule.comparison === "atMost" ? "At most " : "At least ") + rule.target + " " + rule.unit
    : goalStatus(goal);
  return (
    <>
      <Icon className="goal-symbol" size={19} aria-hidden="true" />
      <span className="goal-summary-copy">
        <strong>{goal.title}</strong>
        <span className="goal-meta">
          <span>{detail}</span>
          {!goal.achieved && goal.nextCheckIn && <span data-overdue={goal.nextCheckIn < today}>
            <CalendarDays size={13} /> Check in {goalDate(goal.nextCheckIn, today)}
          </span>}
          {!goal.achieved && goal.targetDate && <span data-overdue={goal.targetDate < today}>
            <Flag size={13} /> Due {goalDate(goal.targetDate, today)}
          </span>}
        </span>
      </span>
      {meter && <span className="goal-meter">
        <span>{meter.done} of {meter.total} {meter.unit}{!rule && " done"}</span>
        <progress value={Math.min(meter.done, meter.total)} max={meter.total} aria-hidden="true" />
      </span>}
      <ChevronRight size={16} className="goal-chevron" aria-hidden="true" />
    </>
  );
}

function GoalEntry({ goal, expanded, toggle, edit, inspect }: {
  goal: PlannerGoal;
  expanded: boolean;
  toggle: () => void;
  edit: () => void;
  inspect?: Inspect;
}) {
  const id = useId();
  return (
    <article className="goal-entry" data-achieved={goal.achieved}>
      <h2>
        <button type="button" className="goal-summary" aria-expanded={expanded} aria-controls={expanded ? id : undefined}
          onClick={toggle}>
          <GoalSummary goal={goal} />
        </button>
      </h2>
      {expanded && <div id={id}>
        <Suspense fallback={<p className="goal-subtle" role="status">Opening goal…</p>}>
          <GoalInspector goal={goal} edit={edit} inspect={inspect} />
        </Suspense>
      </div>}
    </article>
  );
}

function GoalList({ achieved, edit, inspect }: {
  achieved: boolean;
  edit: (goal: PlannerGoal) => void;
  inspect?: Inspect;
}) {
  const goals = useQuery(plannerGoalsQuery);
  const [expanded, setExpanded] = useState<{ id: string; achieved: boolean }>();
  const selected = goals.data?.find(goal => goal.id === expanded?.id);
  const moved = selected && expanded?.achieved === achieved && selected.achieved !== achieved ? selected : null;
  const visible = goals.data?.filter(goal => goal.achieved === achieved);
  return (
    <>
      {goals.error && <p role="alert">{goals.error.message} <Button size="xs" onClick={() => void goals.refetch()}>Retry</Button></p>}
      {goals.isPending && <div className="goals-skeleton" role="status" aria-label="Loading goals"><span /><span /></div>}
      {moved && (
        <div role="status" className="goal-transition">
          <span>{moved.title} {moved.achieved ? "is achieved." : "is active again."}</span>
          <Button size="xs" onClick={() => {
            setExpanded({ id: moved.id, achieved: moved.achieved });
            location.hash = moved.achieved ? goalViews.Achieved : goalViews.Active;
          }}>
            View goal
          </Button>
        </div>
      )}
      {visible?.length === 0 && !moved && <div className="goals-empty">
        <Target size={24} aria-hidden="true" />
        <h2>{achieved ? "No achieved goals yet" : "No active goals yet"}</h2>
        <p>{achieved ? "Goals you finish will appear here." : "Start with a goal in your own words. A number is optional."}</p>
      </div>}
      {visible?.map(goal => <GoalEntry key={goal.id} goal={goal} inspect={inspect}
        expanded={expanded?.id === goal.id} toggle={() => setExpanded(expanded?.id === goal.id ? undefined : { id: goal.id, achieved })}
        edit={() => edit(goal)} />)}
    </>
  );
}

export function PlannerGoalPanel({ dailyTargets, inspect }: { dailyTargets: ReactNode; inspect?: Inspect }) {
  const [editing, setEditing] = useState<PlannerGoal | "new" | null>(null);
  const tab = useSyncExternalStore(subscribeGoalTab, readGoalTab, () => "Active");
  return (
    <section className="planner-goals">
      <header className="goals-heading">
        <h1>Goals</h1>
        {tab !== "Daily targets" && <Button variant="default" onClick={() => setEditing("new")}><Plus /> New goal</Button>}
      </header>
      <nav className="goals-tabs" aria-label="Goal views">
        {goalTabs.map(name => <button type="button" key={name} aria-pressed={tab === name}
          onClick={() => { location.hash = goalViews[name]; }}>{name}</button>)}
      </nav>
      {tab === "Daily targets" ? dailyTargets : <GoalList achieved={tab === "Achieved"} edit={setEditing} inspect={inspect} />}
      {editing && <Suspense fallback={<p role="status">Opening goal editor…</p>}>
        <GoalForm goal={editing === "new" ? undefined : editing}
          onCreated={goal => { location.hash = goal.achieved ? goalViews.Achieved : goalViews.Active; }}
          close={() => setEditing(null)} />
      </Suspense>}
    </section>
  );
}

export function GoalReference({ id }: { id: string }) {
  const query = useQuery(plannerGoalsQuery);
  const goal = query.data?.find(entry => entry.id === id);
  const [mode, setMode] = useState<"closed" | "view" | "edit">("closed");
  return (
    <>
      <Button size="xs" variant="ghost" disabled={!goal} onClick={() => setMode("view")}>
        {goal?.achieved ? <CheckCircle2 /> : <Target />}
        {goal?.title ?? (query.isError ? "Goal unavailable" : "Saving goal…")}
      </Button>
      {goal && mode === "view" && (
        <Modal title={goal.title} className="goal-dialog goal-reference-dialog" close={() => setMode("closed")}>
          <p className="goal-subtle">{goalStatus(goal)}</p>
          <Suspense fallback={<p role="status">Opening goal…</p>}>
            <GoalInspector goal={goal} edit={() => setMode("edit")} />
          </Suspense>
        </Modal>
      )}
      {goal && mode === "edit" && <Suspense fallback={<p role="status">Opening goal editor…</p>}>
        <GoalForm goal={goal} close={() => setMode("view")} />
      </Suspense>}
    </>
  );
}

function LinkGoal({ taskId, goal, close }: { taskId: string; goal: PlannerGoal; close: () => void }) {
  const change = useGoalChange(goal);
  return (
    <form className="goal-link-role" onSubmit={event => {
      event.preventDefault();
      const role = linkRole.parse(new FormData(event.currentTarget).get("role"));
      change.mutate({ action: "link", taskId, role }, { onSuccess: close });
    }}>
      <select name="role" aria-label="Link role">
        <option value="contributes">Contributes</option>
        <option value="satisfies">Completes goal</option>
      </select>
      <Button size="xs" variant="default" disabled={change.isPending} type="submit">Save link</Button>
      {change.error && <p role="alert">{change.error.message}</p>}
    </form>
  );
}

export function TaskGoalLinks({ taskId }: { taskId: string }) {
  const [opened, open] = useState(false);
  const [id, select] = useState("");
  const goals = useQuery({ ...plannerGoalsQuery, enabled: opened });
  const [creating, setCreating] = useState(false);
  const linked = (goals.data ?? []).flatMap(goal => {
    const link = goal.links.find(link => link.taskId === taskId);
    return link ? [{ goal, link }] : [];
  });
  const available = goals.data?.filter(goal => !linked.some(entry => entry.goal.id === goal.id));
  const chosen = available?.find(goal => goal.id === id);
  return (
    <InspectorSection title="Supports goal" icon={Target} count={linked.length} onToggle={open}>
      {goals.error && <p role="alert">{goals.error.message} <Button size="xs" onClick={() => void goals.refetch()}>Retry</Button></p>}
      {goals.isPending && <p role="status">Loading goals…</p>}
      {linked.length > 0 && <ul className="goal-linked-list">
        {linked.map(({ goal, link }) => <GoalLinkRow key={goal.id} goal={goal} link={link} />)}
      </ul>}
      <div className="task-goal-controls">
        {available && available.length > 0 && <label>
          <Link2 size={14} />
          <select aria-label="Goal to link" value={id} onChange={event => select(event.target.value)}>
            <option value="">Choose a goal…</option>
            {available.map(goal => <option key={goal.id} value={goal.id}>{goal.title}</option>)}
          </select>
        </label>}
        <Button size="xs" variant="ghost" onClick={() => setCreating(true)}><Plus /> New goal</Button>
      </div>
      {chosen && <LinkGoal key={id} goal={chosen} taskId={taskId} close={() => select("")} />}
      {creating && <Suspense fallback={<p role="status">Opening goal editor…</p>}>
        <GoalForm supportsTaskId={taskId} close={() => setCreating(false)} />
      </Suspense>}
    </InspectorSection>
  );
}
