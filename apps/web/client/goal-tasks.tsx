import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, ChevronDown, Link2, Plus, Unlink2, X } from "lucide-react";
import { linkRole, type PlannerGoal } from "@2do/api/goals";
import { taskCounts, type TaskLink } from "./goal-model.ts";
import { type GoalMutation, useGoalChange } from "./planner-goal-query.ts";
import { api } from "./query.ts";
import { taskHref } from "./task-navigation.ts";
import { statusIcons, statusLabels } from "./task-status.ts";
import { refreshPlannerChange } from "./planner-cache.ts";
import { Button } from "./ui/button.tsx";

const GoalTaskSearch = lazy(() => import("./goal-task-search.tsx"));
export type Inspect = (taskId: string) => void;

export function LinkActions({ link, change, label = link.title }: {
  link: TaskLink; change: GoalMutation; label?: string;
}) {
  return (
    <div className="goal-link-actions">
      <label className="goal-role">
        <select aria-label={"Role for " + label} value={link.role} disabled={change.isPending}
          onChange={event => change.mutate({ action: "link", taskId: link.taskId, role: linkRole.parse(event.target.value) })}>
          <option value="contributes">Contributes</option>
          <option value="satisfies">Completes goal</option>
        </select>
        <ChevronDown size={13} aria-hidden="true" />
      </label>
      <Button variant="ghost" size="icon" title="Unlink" aria-label={"Unlink " + label}
        disabled={change.isPending} onClick={() => change.mutate({ action: "link", taskId: link.taskId, role: null })}>
        <Unlink2 />
      </Button>
    </div>
  );
}

export function GoalLinkRow({ goal, link }: { goal: PlannerGoal; link: TaskLink }) {
  const change = useGoalChange(goal);
  return (
    <li className="goal-linked-item">
      <span>{goal.title}</span>
      <LinkActions link={link} label={goal.title} change={change} />
      {change.error && <small role="alert">{change.error.message}</small>}
    </li>
  );
}

function AddTask({ goalId, close }: { goalId: string; close: () => void }) {
  const [title, setTitle] = useState("");
  const [id] = useState(() => crypto.randomUUID());
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.focus(); }, []);
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: (text: string) => api.POST("/api/tasks", { body: { id, title: text, supportsGoalId: goalId } }),
    onSuccess: async () => {
      await refreshPlannerChange(client, { kind: "create", id }, false);
      close();
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (title.trim() && !create.isPending) create.mutate(title.trim());
  }
  return (
    <form className="goal-add-task" onSubmit={submit}>
      <div>
        <input aria-label="New supporting task" placeholder="What’s the next step?" maxLength={240} required
          ref={field} disabled={create.isPending} value={title} onChange={event => setTitle(event.target.value)}
          onKeyDown={event => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            close();
          }} />
        <Button type="submit" size="icon" variant="default" disabled={!title.trim() || create.isPending}
          aria-label="Save supporting task" title="Save task (Enter)"><Check /></Button>
        <Button size="icon" variant="ghost" onClick={close} disabled={create.isPending}
          aria-label="Cancel new task" title="Cancel (Esc)"><X /></Button>
      </div>
      {create.error && <p role="alert">{create.error.message}</p>}
    </form>
  );
}

function GoalTaskRow({ link, inspect, change }: { link: TaskLink; inspect?: Inspect; change: GoalMutation }) {
  const Icon = statusIcons[link.status];
  const href = typeof location === "undefined" ? "/app/goals?task=" + link.taskId :
    taskHref(new URL(location.href), { id: link.taskId, graph: false });
  return (
    <li className="goal-linked-item" data-status={link.status}>
      <a href={href} onClick={event => {
        if (!inspect || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        inspect(link.taskId);
      }}>
        <Icon size={16} aria-label={statusLabels[link.status]} />
        <span>{link.title}{link.status === "cancelled" && <small> · Cancelled</small>}</span>
        <ArrowUpRight size={13} aria-hidden="true" />
      </a>
      <LinkActions link={link} change={change} />
    </li>
  );
}

export function SupportingTasks({ goal, inspect, change }: {
  goal: PlannerGoal; inspect?: Inspect; change: GoalMutation;
}) {
  const [action, setAction] = useState<"add" | "link" | null>(null);
  const add = useRef<HTMLButtonElement>(null);
  const [all, showAll] = useState(false);
  const { cancelled } = taskCounts(goal.links);
  const sorted = goal.links.toSorted((a, b) =>
    Number(a.status !== "planned") - Number(b.status !== "planned") ||
    Number(a.status === "cancelled") - Number(b.status === "cancelled"));
  function close() {
    setAction(null);
    if (action === "add") add.current?.focus();
  }
  return (
    <section className="goal-work" aria-label="Supporting tasks">
      <div className="goal-section-title">
        <h3>Supporting tasks</h3>
        <Button size="xs" variant="ghost" ref={add} aria-expanded={action === "add"}
          onClick={() => setAction(action === "add" ? null : "add")} disabled={change.isPending}>
          <Plus /> Add task
        </Button>
        <Button size="xs" variant="ghost" onClick={() => { change.reset(); setAction("link"); }}
          disabled={change.isPending || action === "add"}><Link2 /> Link existing</Button>
      </div>
      {action === "add" && <AddTask goalId={goal.id} close={close} />}
      {action === "link" && (
        <Suspense fallback={<p role="status">Opening search…</p>}>
          <GoalTaskSearch goal={goal} change={change} close={close} />
        </Suspense>
      )}
      {sorted.length > 0 ? (
        <ul className="goal-linked-list">
          {(all ? sorted : sorted.slice(0, 5)).map(link => (
            <GoalTaskRow key={link.taskId} link={link} inspect={inspect} change={change} />
          ))}
        </ul>
      ) : !action && <p className="goal-subtle">No linked tasks yet.</p>}
      {sorted.length > 5 && <Button size="xs" variant="ghost" onClick={() => showAll(!all)}>
        {all ? "Show fewer" : "Show all " + sorted.length + " tasks"}
      </Button>}
      {cancelled > 0 && <p className="goal-subtle">Task progress excludes cancelled work.</p>}
      {change.error && change.variables?.action === "link" && action !== "link" && <p role="alert">{change.error.message}</p>}
    </section>
  );
}
