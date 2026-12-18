import type { Task } from "@2do/api/plan";

export type WeekStart = 0 | 1;

export function dayKey(date: Date) {
	return [
		date.getFullYear(),
		String(date.getMonth() + 1).padStart(2, "0"),
		String(date.getDate()).padStart(2, "0"),
	].join("-");
}
export function isCarryoverShadow(task: Task, date: string) {
	return task.currentDay !== date && !!task.carriedFrom?.includes(date);
}
export function carryoverShadowDetails(task: Task, date: string) {
	return {
		label: [task.title, dueDay(task) === date && dueLabel(task)].filter(Boolean).join(" · "),
		destination: task.currentDay ?? "backlog",
	};
}
export function onDay(task: Task, day: Date) {
	const date = dayKey(day);
	if ((!task.deadlineEventId && dueDay(task) === date) || (!task.schedule && task.currentDay === date)) return true;
	return !isCarryoverShadow(task, date) && scheduledOnDay(task, day);
}
export function scheduledOnDay(task:Task,day:Date) {
	if(task.workSessions?.some(b=>dayKey(new Date(b.start))<=dayKey(day) && new Date(b.end).getTime()>new Date(day.getFullYear(),day.getMonth(),day.getDate()).getTime())) return true;
	const s=task.schedule;
	if (!s) return false;
	if (s.type === "day") {
		const key = dayKey(day);
		return s.endDateExclusive ? s.date <= key && key < s.endDateExclusive : s.date === key;
	}
	const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
	const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
	return Date.parse(s.start) < +next && Date.parse(s.end) > +start;
}
function monthOffset(date: Date, weekStart: WeekStart) {
	const first = new Date(date.getFullYear(), date.getMonth(), 1);
	return (first.getDay() - weekStart + 7) % 7;
}
export function weekOfMonth(date: Date, weekStart: WeekStart) {
	return 1 + Math.floor((monthOffset(date, weekStart) + date.getDate() - 1) / 7);
}
export function monthDays(date: Date, weekStart: WeekStart = 0) {
	const year = date.getFullYear(),
		month = date.getMonth();
	const offset = monthOffset(date, weekStart);
	const count = new Date(year, month + 1, 0).getDate();
	return Array.from(
		{ length: Math.ceil((count + offset) / 7) * 7 },
		(_, i) => new Date(year, month, 1 - offset + i),
	);
}

export const views = ["week", "calendar", "backlog", "overview", "goals", "habits"] as const;
export type View = (typeof views)[number];
const dateFormats = new Map<string, Intl.DateTimeFormat>();
export function formatDate(date: Date, options: Intl.DateTimeFormatOptions) {
	// A single notebook window repeats the same handful of labels for up to
	// 21 editors. Reuse formatters instead of constructing one per label.
	if (!Number.isFinite(date.getTime())) return date.toLocaleDateString(undefined, options);
	const key = JSON.stringify(options);
	let formatter = dateFormats.get(key);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat(undefined, options);
		dateFormats.set(key, formatter);
	}
	return formatter.format(date);
}
export const fullDate = (date: Date) =>
	formatDate(date, { weekday: "long", month: "long", day: "numeric" });
export function offsetDay(date: Date, offset: number) {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);
}
export const nextPeriods = {
	nextDay: "Next day",
	nextWeek: "Next week",
	nextMonth: "Next month",
} as const;
export type NextPeriod = keyof typeof nextPeriods;
export const previousPeriods = {
	previousDay: "Previous day",
	previousWeek: "Previous week",
	previousMonth: "Previous month",
} as const;
export type PreviousPeriod = keyof typeof previousPeriods;
export function nextDate(date: Date, period: NextPeriod) {
	if (period !== "nextMonth") return offsetDay(date, period === "nextWeek" ? 7 : 1);
	const lastDay = new Date(date.getFullYear(), date.getMonth() + 2, 0);
	return new Date(lastDay.getFullYear(), lastDay.getMonth(), Math.min(date.getDate(), lastDay.getDate()));
}
export function previousDate(date: Date, period: PreviousPeriod) {
	if (period === "previousDay") return offsetDay(date, -1);
	if (period === "previousWeek") return offsetDay(date, -7);
	const lastDay = new Date(date.getFullYear(), date.getMonth(), 0);
	return new Date(lastDay.getFullYear(), lastDay.getMonth(), Math.min(date.getDate(), lastDay.getDate()));
}
export function startOfWeek(date: Date, weekStart: WeekStart = 0) {
	return offsetDay(date, -((date.getDay() - weekStart + 7) % 7));
}
export function weekDays(date: Date, weekStart: WeekStart = 0) {
	const start = startOfWeek(date, weekStart);
	return Array.from({ length: 7 }, (_, i) => offsetDay(start, i));
}
export function timeRange(task: Task) {
	const s = task.schedule;
	if (!s || s.type === "day") return "";
	const start = new Date(s.start),
		end = new Date(s.end);
	const fmt = (d: Date) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
	const endLabel =
		dayKey(start) === dayKey(end)
			? fmt(end)
			: formatDate(end, { month: "short", day: "numeric" }) + " " + fmt(end);
	return (s.type === "window" ? "Available " : "") + fmt(start) + "–" + endLabel;
}

/** Chronological start in local time, including date-only entries at local midnight. */
export function scheduleStart(schedule: NonNullable<Task["schedule"]>) {
	return new Date(schedule.type === "day" ? schedule.date + "T00:00:00" : schedule.start);
}

export function dueDay(task:Task) {
	return task.due?.type==="day"?task.due.date:task.due?.type==="time"?dayKey(new Date(task.due.at)):undefined;
}
export function dueLabel(task:Task) {
	const due=task.due;
	if (!due) return "";
	const timed=due.type==="time";
	const overdue=task.kind === "task" && task.status === "planned" && (timed ? Date.parse(due.at)<Date.now() : due.date<dayKey(new Date()));
	return (task.kind === "event" ? "Deadline " : overdue?"Overdue · ":"Due ")+(timed?new Date(due.at).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}):due.date);
}

export function prerequisitePending(task:Task,now=new Date()){
  if(task.completed)return false;
  if(task.kind!=="event")return true;
  if(task.schedule?.type==="fixed")return Date.parse(task.schedule.end)>+now;
  if(task.schedule?.type==="day")return (task.schedule.endDateExclusive??dayKey(offsetDay(new Date(task.schedule.date+"T00:00:00"),1)))>dayKey(now);
  return !task.due || (task.due.type==="time"?Date.parse(task.due.at)>+now:task.due.date>=dayKey(now));
}
