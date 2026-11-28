import type { Task } from "@2do/api/plan";
import { dayKey, isCarryoverShadow, onDay } from "./calendar.ts";

// A referenced parent may own unscheduled children that appear only in its notebook entry.
export function notebookDayTasks(tasks: Task[], day: Date, refs: ReadonlySet<string>) {
	const date = dayKey(day);
	const nested = new Map<string, Task[]>();
	const byId = new Map(tasks.map(task => [task.id, task]));
	const scheduled = tasks.filter(task => {
		if (refs.has(task.id) || isCarryoverShadow(task, date)) return false;
		const scheduledHere = onDay(task, day);
		if (!scheduledHere && (task.schedule || task.currentDay || task.due)) return false;
		let parent = task.parentId && byId.get(task.parentId);
		while (parent) {
			if (refs.has(parent.id) && !isCarryoverShadow(parent, date)) {
				const group = nested.get(parent.id) ?? [];
				group.push(task);
				nested.set(parent.id, group);
				return false;
			}
			if (!onDay(parent, day)) break;
			parent = parent.parentId && byId.get(parent.parentId);
		}
		return scheduledHere;
	});
	const carried = tasks.filter(task => !refs.has(task.id) && isCarryoverShadow(task, date));
	return { scheduled, nested, carried };
}
