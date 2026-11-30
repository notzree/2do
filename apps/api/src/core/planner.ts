import { Temporal } from "@js-temporal/polyfill";
import { scheduleDay, shiftSchedule } from "./task-days.ts";
import type { TaskOutline } from "../extractors/subtasks.ts";
import { createTask } from "../interfaces/plan.ts";
import type { TaskTiming } from "../extractors/task-time.ts";
import type { PlannerDatabase } from "../interfaces/database.ts";
import type {
	CreateTask,
	Direction,
	Edge,
	PatchTask,
	Plan,
	PlanReader,
	Task,
	TaskSearch,
} from "../interfaces/plan.ts";

import { PlannerError } from "./planner-error.ts";
export { PlannerError } from "./planner-error.ts";

export class Planner implements PlanReader {
	constructor(
		private readonly db: PlannerDatabase,
		private readonly onTaskChanged?: (task: Task, previous?: Task, rawInput?: string, classify?: boolean) => void,
		readonly titleZone: (id?: string) => string = () => "UTC",
		private readonly beforeTaskRemoved?: (id: string) => void,
		private readonly linkGoal?: (goalId: string, taskId: string) => void,
	) {}

	revision() { return this.db.revision(); }
	get(id: string): Task {
		const task = this.db.task(id);
		if (!task) throw new PlannerError(404, "Task not found");
		return task;
	}
	search(input: TaskSearch) {
		return this.db.search(input);
	}
	plan(): Plan {
		const tasks = this.db.tasks();
		const edges = this.db.edges();
		const successors = new Map<string, string[]>();
		const indegree = new Map(tasks.map((t) => [t.id, 0]));
		const byId = new Map(tasks.map((t) => [t.id, t]));
		for (const { from, to } of edges) {
			const children = successors.get(from) ?? [];
			children.push(to);
			successors.set(from, children);
			indegree.set(to, indegree.get(to)! + 1);
		}
		const ordered = tasks.filter((t) => indegree.get(t.id) === 0);
		for (const current of ordered) {
			for (const next of successors.get(current.id) ?? []) {
				const remaining = indegree.get(next)! - 1;
				indegree.set(next, remaining);
				if (remaining === 0) ordered.push(byId.get(next)!);
			}
		}
		if (ordered.length !== tasks.length) throw new Error("Stored plan contains a cycle");
		return { revision: this.db.revision(), tasks: ordered, edges };
	}
  reorderSubtasks(parentId:string, before:string[], after:string[]) {
    this.get(parentId);
    return this.db.transaction(() => {
      // The agenda starts with topological plan order. Its stable sibling sort
      // preserves that order for legacy children that have no explicit rank.
      const children=this.plan().tasks.filter(t=>t.parentId===parentId).sort(
        (a,b)=>(a.siblingOrder??Infinity)-(b.siblingOrder??Infinity));
      if(children.length!==before.length || children.some((child,i)=>child.id!==before[i]))
        throw new PlannerError(409,"The subtask order changed. Read the current order.");
      const byId=new Map(children.map(t=>[t.id,t]));
      if(after.length!==children.length || new Set(after).size!==after.length || after.some(id=>!byId.has(id)))
        throw new PlannerError(409,"Choose every child of this task exactly once.");
      if(before.every((id,i)=>id===after[i])) return {order:after};
      const revision=this.db.revision()+1;
      after.forEach((id,siblingOrder)=>{
        const old=byId.get(id)!;
        if(old.siblingOrder===siblingOrder) return;
        const updated={...old,siblingOrder,revision};
        this.db.update(updated);
        this.onTaskChanged?.(updated,old);
      });
      this.db.advanceRevision();
      return {order:after};
    });
  }
	traverse(id: string, direction: Direction) {
		this.get(id);
		return this.db.reachable(id, direction);
	}
	private checkParent(id: string, parentId: string | null) {
		let ancestor = parentId;
		while (ancestor) {
			if (ancestor === id) throw new PlannerError(409, "A task cannot contain itself");
			ancestor = this.get(ancestor).parentId;
		}
	}
	createOutline(input: CreateTask, outline?: TaskOutline, rawInput?: string, timing?: TaskTiming, capturedOn?: string) {
		if (!outline) return this.create(input, rawInput, timing, { capturedOn });
		return this.db.transaction(() => {
			const parent = this.create({ ...input, title: outline.title }, rawInput ?? input.title, timing, { capturedOn });
			for (const [siblingOrder, title] of outline.children.entries()) {
				this.create(createTask.parse({
					title, parentId: parent.id, completed: parent.completed,
					schedule: parent.currentDay ? { type: "day", date: parent.currentDay } : null,
					titleContext: input.titleContext,
				}), undefined, undefined, { siblingOrder, capturedOn: parent.createdDate });
			}
			return parent;
		});
	}
	create(input: CreateTask, rawInput?: string, timing: TaskTiming = {}, { siblingOrder, capturedOn, classify }: { siblingOrder?: number; capturedOn?: string; classify?: boolean } = {}): Task {
		return this.db.transaction(() => {
			const { placement, supportsGoalId, titleContext: context, id = crypto.randomUUID(), ...fields } = input;
			if (this.db.task(id)) throw new PlannerError(409, "Task ID already exists");
			const zone = context?.timeZone ?? this.titleZone();
			const due = fields.due === undefined ? timing.due : fields.due;
			const defaultDay = !due && context?.defaultDate
				? { type: "day" as const, date: context.defaultDate }
				: null;
			const task: Task = {
				id,
				...fields,
				createdDate: capturedOn ?? Temporal.Now.plainDateISO(zone).toString(),
				...(siblingOrder !== undefined && { siblingOrder }),
				...(due !== undefined && { due }),
				schedule: fields.schedule === undefined ? timing.schedule ?? defaultDay : fields.schedule,
				durationMinutes: fields.durationMinutes === undefined ? timing.durationMinutes ?? null : fields.durationMinutes,
				revision: this.db.revision() + 1,
			};
			task.currentDay = scheduleDay(task.schedule, zone) ?? (task.kind === "event" && (task.due || fields.schedule === null) ? null : context?.defaultDate ?? null);
			this.validateItem(task, fields.due);
			this.checkParent(id, task.parentId);
			this.db.insert(task);
			if (supportsGoalId) {
				if (!this.linkGoal) throw new PlannerError(409, "Goal linking is unavailable.");
				this.linkGoal(supportsGoalId, id);
			}
			if (placement) {
				const { anchor, side } = placement;
				if (anchor === id) throw new PlannerError(409, "A task cannot depend on itself");
				this.get(anchor);
				const before = side === "before";
				for (const neighbor of this.db.neighbors(anchor, before ? "ancestors" : "descendants")) {
					this.db.unlink(before ? { from: neighbor, to: anchor } : { from: anchor, to: neighbor });
					this.db.link(before ? { from: neighbor, to: id } : { from: id, to: neighbor });
				}
				this.db.link(before ? { from: id, to: anchor } : { from: anchor, to: id });
			}
			this.db.advanceRevision();
			this.onTaskChanged?.(task, undefined, rawInput, classify);
			return task;
		});
	}
	private validateItem(item: Task, explicitDue?: Task["due"], previous?: Task) {
		if (item.kind === "event" && item.completed && !(previous?.kind === "event" && previous.completed))
			throw new PlannerError(409, "Events have no completion checkbox.");
		if (!item.deadlineEventId) return;
		if (item.kind !== "task" || item.id === item.deadlineEventId)
			throw new PlannerError(409, "Only a task can link to a deadline event.");
		if (explicitDue !== undefined)
			throw new PlannerError(409, "Edit the linked event to change the deadline.");
		const event = this.get(item.deadlineEventId);
		if (event.kind !== "event" || (!event.due && previous?.deadlineEventId !== event.id))
			throw new PlannerError(409, "Choose an event with a deadline.");
		item.due = event.due;
	}
	update(id: string, patch: PatchTask, timing: TaskTiming = {}, { classify }: { classify?: boolean } = {}) {
		return this.db.transaction(() => {
			const previous = this.get(id);
			if (patch.revision !== previous.revision)
				throw new PlannerError(409, "This task changed. Read the latest task before saving.");
			const updated = { ...previous, ...patch, revision: this.db.revision() + 1 };
			if (patch.title && patch.title !== previous.title) {
				if (patch.due === undefined && !previous.due && timing.due) updated.due = timing.due;
				if (
					patch.schedule === undefined &&
					(!previous.schedule || previous.schedule.type === "day") &&
					timing.schedule
				)
					updated.schedule = timing.schedule;
				if (
					patch.durationMinutes === undefined &&
					previous.durationMinutes === null &&
					timing.durationMinutes
				)
					updated.durationMinutes = timing.durationMinutes;
			}
			if (updated.schedule !== previous.schedule)
				updated.currentDay = scheduleDay(updated.schedule, this.titleZone(id)) ?? null;
			if (patch.parentId !== undefined) this.checkParent(id, updated.parentId);
			this.validateItem(updated, patch.due, previous);
			this.db.update(updated);
			if (previous.kind === "event" && (updated.kind !== "event" || JSON.stringify(previous.due) !== JSON.stringify(updated.due))) {
				for (const linked of this.db.deadlineDependents(id)) {
					if (updated.kind !== "event" || !updated.due)
						throw new PlannerError(409, "Unlink the tasks before removing this deadline.");
					const next = { ...linked, due: updated.due, revision: updated.revision };
					this.db.update(next);
					this.onTaskChanged?.(next, linked);
				}
			}
			this.db.advanceRevision();
			this.onTaskChanged?.(updated, previous, undefined, classify);
			return updated;
		});
	}
	carry(task: Task, from: string, to: string, zone: string, createdDate?: string) {
		const updated: Task = { ...task, currentDay: to, schedule: shiftSchedule(task.schedule, to, zone),
			createdDate: task.createdDate ?? createdDate, carriedFrom: [...(task.carriedFrom ?? []), from],
			revision: this.db.revision() + 1 };
		this.db.update(updated);
		this.db.advanceRevision();
		this.onTaskChanged?.(updated, task);
	}
	remove(id: string, expectedRevision?: number) {
		return this.db.transaction(() => {
			const parent = this.db.task(id);
			if (parent) {
				this.beforeTaskRemoved?.(id);
				if (parent.kind === "event" && this.db.deadlineDependents(id).length)
					throw new PlannerError(409, "Unlink the tasks before deleting this deadline.");
				if (expectedRevision !== undefined && expectedRevision !== parent.revision)
					throw new PlannerError(
						409,
						"This task changed. Review the current task before deleting it.",
					);
				const revision = this.db.revision() + 1;
				for (const child of this.db.children(id)) {
					const updated = { ...child, parentId: parent.parentId, revision };
					this.db.update(updated);
					this.onTaskChanged?.(updated, child);
				}
				this.db.advanceRevision();
			}
			const receipt = this.db.remove(id);
			if (!parent && !receipt.pages.length) throw new PlannerError(404, "Task not found");
			return receipt;
		});
	}
	setDependency(edge: Edge, present: boolean, expectedRevision?: number) {
		this.db.transaction(() => {
			this.get(edge.from);
			this.get(edge.to);
			if (
				present &&
				(edge.from === edge.to || this.db.reachable(edge.to, "descendants").includes(edge.from))
			) {
				throw new PlannerError(409, "This dependency would create a cycle");
			}
			const changed = present ? this.db.link(edge) : this.db.unlink(edge);
			if (!changed) return;
			if (expectedRevision !== undefined && expectedRevision !== this.db.revision())
				throw new PlannerError(409, "The plan changed. Review its dependencies before saving.");
			this.db.advanceRevision();
		});
	}
}
