import { expect, it } from "vite-plus/test";
import type { Task } from "@2do/api/plan";
import { onDay } from "./calendar.ts";
import { notebookDayTasks } from "./notebook-day-tasks.ts";

it("gives each carried outline one draggable notebook block on its destination day", () => {
	const date = "2026-12-02";
	const day = new Date(date + "T12:00:00");
	const parent: Task = { id: crypto.randomUUID(), title: "Project", kind: "task", status: "planned", completed: false,
		parentId: null, revision: 1, durationMinutes: null, currentDay: date, schedule: { type: "day", date },
		carriedFrom: ["2026-12-01"] };
	const child = { ...parent, id: crypto.randomUUID(), parentId: parent.id };
	const tasks = [child, parent];
	const projected = notebookDayTasks(tasks, day, new Set());
	expect(projected.carryoverBlocks).toEqual([parent.id]);
	expect(projected.scheduled).toEqual([]);
	expect(projected.nested.get(parent.id)).toEqual([child]);
	expect(notebookDayTasks(tasks, day, new Set([parent.id])).carryoverBlocks).toEqual([]);
	expect(notebookDayTasks([child], day, new Set()).carryoverBlocks).toEqual([child.id]);
	const previous = notebookDayTasks(tasks, new Date(2026, 11, 1), new Set());
	expect(previous.carryoverBlocks).toEqual([]);
	expect(previous.carried).toEqual(tasks);
});

it("projects timed events by local overlap even when their stored day differs", () => {
	const day = new Date(2026, 10, 26, 20);
	const nextDay = new Date(2026, 10, 27);
	const event: Task = {
		id: crypto.randomUUID(),
		title: "Evening event",
		kind: "event",
		parentId: null,
		status: "planned", completed: false,
		revision: 1,
		durationMinutes: null,
		currentDay: "2026-11-27",
		schedule: {
			type: "fixed",
			start: day.toISOString(),
			end: new Date(+day + 3600_000).toISOString(),
		},
	};
	expect(onDay(event, day)).toBe(true);
	expect(onDay(event, nextDay)).toBe(false);
	expect(onDay({ ...event, schedule: null }, nextDay)).toBe(true);
});

it("shows a shared cutoff once and projects supporting work on its own days", () => {
  const event: Task = {id: crypto.randomUUID(), kind: "event", title: "Submissions close",
    due: {type: "day", date: "2026-12-04"}, schedule: null, parentId: null,
    status: "planned", completed: false, revision: 1, durationMinutes: null};
  const work: Task = {...event, id: crypto.randomUUID(), kind: "task", title: "Submit report",
    deadlineEventId: event.id, schedule: {type: "day", date: "2026-12-01", endDateExclusive: "2026-12-03"}};
  expect([event, work].filter(t => onDay(t, new Date(2026, 11, 4)))).toEqual([event]);
  expect([event, work].filter(t => onDay(t, new Date(2026, 11, 2)))).toEqual([work]);
  expect(onDay(work, new Date(2026, 11, 3))).toBe(false);
});
