import { Temporal } from "@js-temporal/polyfill";
import { scheduleDay, shiftSchedule } from "./task-days.ts";
import type { CaptureChange, TaskCaptureContext } from "../interfaces/core-type.ts";
import type { TaskOutline } from "../extractors/subtasks.ts";
import { createTask,schedule as canonicalSchedule } from "../interfaces/plan.ts";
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

function resolveCreateSchedule(input:Exclude<CreateTask["schedule"],undefined>,zone?:string){
  if(!input || input.type==="day")return input;
  function instant(value:string){
    try{Temporal.Instant.from(value);return value;}catch{
      if(!zone)throw new PlannerError(400,"Include a UTC offset or a time zone for this local time.");
      try{return Temporal.PlainDateTime.from(value).toZonedDateTime(zone,{disambiguation:"reject"}).toInstant().toString();}
      catch{throw new PlannerError(400,"This clock time is invalid or ambiguous in "+zone+". Supply an explicit UTC offset.");}
    }
  }
  return canonicalSchedule.parse({...input,start:instant(input.start),end:instant(input.end)});
}
export class Planner implements PlanReader {
	constructor(
		private readonly db: PlannerDatabase,
		private readonly onTaskChanged?: (task: Task, previous?: Task, rawInput?: string, classify?: boolean, capture?: CaptureChange) => void,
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
  setSeriesMetadata(id:string,fields:Pick<Task,"recurrence"|"seriesId"|"occurrenceDay">) {
    const previous=this.get(id);
    const updated={...previous,...fields,revision:this.db.revision()+1};
    this.db.update(updated);this.db.advanceRevision();
    return updated;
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
	createOutline(input: CreateTask, outline?: TaskOutline, rawInput?: string, timing?: TaskTiming, capturedOn?: string, {explicitTypeId, extractCore = true}: {explicitTypeId?: string; extractCore?: boolean} = {}) {
		if (!outline) return this.create(input, rawInput, timing, { capturedOn, explicitTypeId, extractCore });
		return this.db.transaction(() => {
			const parent = this.create({ ...input, rawInput: rawInput ?? input.title, title: outline.title }, rawInput ?? input.title, timing, { capturedOn, explicitTypeId, extractCore });
			this.addChildren(parent, outline.children, input.titleContext);
			return parent;
		});
	}
	private addChildren(parent: Task, children: string[], titleContext: CreateTask["titleContext"]) {
			for (const [siblingOrder, title] of children.entries()) {
				this.create(createTask.parse({
					title, parentId: parent.id, completed: parent.completed,
					schedule: parent.currentDay ? { type: "day", date: parent.currentDay } : null,
					titleContext,
				}), undefined, undefined, { siblingOrder, capturedOn: parent.createdDate });
			}
	}

	private creationFields(input: CreateTask, timing: TaskTiming, capturedOn?: string, siblingOrder?: number,
		occurrence?: {seriesId:string; occurrenceDay:string}) {
			const { rawInput, placement: _placement, supportsGoalId: _goal, timeZone: explicitZone, backlog = timing.backlog, titleContext: context, id = crypto.randomUUID(), ...fields } = input;
			const zone = explicitZone ?? context?.timeZone ?? this.titleZone();
			const due = fields.due === undefined ? timing.due : fields.due;
			const fallbackDate=context?.defaultDate ?? ((fields.recurrence??timing.recurrence)?Temporal.Now.plainDateISO(zone).toString():undefined);
      const defaultDay = !backlog && !due && fallbackDate
				? { type: "day" as const, date: fallbackDate }
				: null;
			const task: Task = {
				id,
				...fields,
				...(rawInput && rawInput !== fields.title && {rawInput}),
        ...occurrence,
        ...(fields.study===undefined && timing.study && fields.kind==="task" && {study:true}),
        ...(fields.recurrence === undefined && timing.recurrence && {recurrence:timing.recurrence}),
        ...(fields.reminder === undefined && timing.reminder && {reminder:timing.reminder}),
        ...(fields.meeting === undefined && fields.kind === "event" && timing.meeting && {meeting:timing.meeting}),
        ...(fields.completed && {completedAt:new Date().toISOString()}),
				createdDate: capturedOn ?? Temporal.Now.plainDateISO(zone).toString(),
				...(siblingOrder !== undefined && { siblingOrder }),
				...(due !== undefined && { due }),
				schedule: fields.schedule === undefined ? timing.schedule ?? defaultDay : resolveCreateSchedule(fields.schedule, explicitZone??context?.timeZone),
				durationMinutes: fields.durationMinutes === undefined ? timing.durationMinutes ?? null : fields.durationMinutes,
				revision: this.db.revision() + 1,
			};
			if(fields.schedule===undefined && task.recurrence?.weekdays?.length && task.schedule){
        const start=Temporal.PlainDate.from(scheduleDay(task.schedule,task.recurrence.timeZone)!);
        const offset=Math.min(...task.recurrence.weekdays.map(d=>(d-start.dayOfWeek+7)%7));
        if(offset)task.schedule=shiftSchedule(task.schedule,start.add({days:offset}).toString(),task.recurrence.timeZone);
      }
      task.currentDay = scheduleDay(task.schedule, zone) ?? (task.kind === "event" && (task.due || fields.schedule === null) ? null : backlog ? null : context?.defaultDate ?? null);
		return task;
	}

	applyCapture(task: Task, capture: TaskCaptureContext, timing: TaskTiming, rawInput: string, outline?: TaskOutline) {
		if (task.revision !== capture.revision) return task;
		const updated = {...task};
		if (outline && this.db.children(task.id).length) outline = undefined;
		if (capture.action === "create") {
			const parsed = this.creationFields({...capture.input, id: task.id}, timing, task.createdDate, task.siblingOrder);
			for (const field of ["schedule","due","durationMinutes","reminder","meeting","recurrence","study","currentDay"] as const) {
				if (parsed[field] !== undefined) Object.assign(updated, {[field]: parsed[field]});
			}
			if (outline) updated.title = outline.title;
			if (outline) updated.rawInput = rawInput;
		} else {
			this.applyRenameTiming(updated, task, capture.patch, timing);
			if (updated.schedule !== task.schedule)
				updated.currentDay = scheduleDay(updated.schedule, capture.timeZone) ?? null;
		}
		for (const field of capture.protectedFields ?? []) {
			if (Object.hasOwn(task, field)) Object.assign(updated, {[field]: task[field]});
			else Reflect.deleteProperty(updated, field);
		}
		if (
			updated.recurrence &&
			!task.recurrence &&
			((!updated.schedule && !updated.due) ||
				(updated.kind === "event" && updated.recurrence.afterCompletion))
		)
			delete updated.recurrence;
		if (updated.kind !== "event" && updated.meeting && !task.meeting) delete updated.meeting;
		if (JSON.stringify(updated) !== JSON.stringify(task)) {
			updated.revision = this.db.revision() + 1;
			this.validateItem(updated, undefined, task);
			this.db.update(updated);
			this.db.advanceRevision();
			this.onTaskChanged?.(updated, task, capture.action === "create" ? capture.input.rawInput ?? capture.input.title : undefined, false);
		}
		if (capture.action === "create") {
			this.linkPrerequisites(task.id, timing);
			if (outline)
				this.addChildren(updated, outline.children, capture.input.titleContext);
		}
		return updated;
	}

	create(input: CreateTask, rawInput?: string, timing: TaskTiming = {}, { siblingOrder, capturedOn, classify, occurrence, explicitTypeId, extractCore = true }: { extractCore?: boolean; explicitTypeId?: string; siblingOrder?: number; capturedOn?: string; classify?: boolean; occurrence?: {seriesId:string; occurrenceDay:string} } = {}): Task {
		return this.db.transaction(() => {
			const {placement, supportsGoalId} = input;
			const task = this.creationFields(input, timing, capturedOn, siblingOrder, occurrence);
			const {id} = task;
			if (this.db.task(id)) throw new PlannerError(409, "Task ID already exists");
			this.validateItem(task, input.due);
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
			this.linkPrerequisites(id, timing);
			this.db.advanceRevision();
			this.onTaskChanged?.(task, undefined, rawInput ?? input.rawInput, classify, extractCore ? {action:"create", input, explicitTypeId} : undefined);
			return task;
		});
	}
	private linkPrerequisites(id: string, timing: TaskTiming) {
      for(const title of timing.prerequisiteTitles ?? []){
        const found=this.db.search({title,limit:50});
        const exact=found.tasks.filter(t=>t.id!==id && t.title.toLowerCase()===title.toLowerCase());
        if(!found.nextCursor && exact.length===1 && !this.db.reachable(id, "descendants").includes(exact[0].id))
          this.db.link({from:exact[0].id,to:id});
      }
	}

	private validateItem(item: Task, explicitDue?: Task["due"], previous?: Task) {
		if (item.recurrence && (!item.schedule && !item.due || item.kind === "event" && item.recurrence.afterCompletion))
      throw new PlannerError(409, "Choose a start day or deadline for the repeat. Events repeat on calendar dates.");
    if (item.kind !== "event" && item.meeting) throw new PlannerError(409, "Meeting details belong to events.");
    if(item.workSessions?.length){
      const ordered=[...item.workSessions].sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
      if(ordered.some((b,i)=>i>0 && Date.parse(b.start)<Date.parse(ordered[i-1].end)))throw new PlannerError(409,"Work sessions for a task cannot overlap.");
    }
    if (item.kind === "event" && item.workSessions?.length) throw new PlannerError(409,"Only tasks have work sessions.");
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
	private applyRenameTiming(updated: Task, previous: Task, patch: PatchTask, timing: TaskTiming) {
        if (previous.recurrence === undefined && patch.recurrence === undefined && timing.recurrence) updated.recurrence = timing.recurrence;
        if (previous.reminder === undefined && patch.reminder === undefined && timing.reminder) updated.reminder = timing.reminder;
        if (updated.kind === "event" && previous.meeting === undefined && patch.meeting === undefined && timing.meeting) updated.meeting = timing.meeting;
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

	update(id: string, patch: PatchTask, timing: TaskTiming = {}, { classify, extractCore = true, timeZone }: { classify?: boolean; extractCore?: boolean; timeZone?: string } = {}) {
		return this.db.transaction(() => {
			const previous = this.get(id);
			if (patch.revision !== previous.revision)
				throw new PlannerError(409, "This task changed. Read the latest task before saving.");
			const {inheritReminder,...changes}=patch;
			const updated = { ...previous, ...changes, revision: this.db.revision() + 1 };
      if(inheritReminder) delete updated.reminder;
			if (patch.completed !== undefined && patch.completed !== previous.completed)
        updated.completedAt = patch.completed ? new Date().toISOString() : null;
			if (patch.title && patch.title !== previous.title) {
				delete updated.rawInput;
				this.applyRenameTiming(updated, previous, patch, timing);
			}
			if (patch.schedule !== undefined)
				updated.currentDay = scheduleDay(updated.schedule, timeZone ?? this.titleZone(id)) ?? null;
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
			this.onTaskChanged?.(updated, previous, undefined, classify, {action:"rename", patch, extractCore});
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
