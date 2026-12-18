import { recordScopeKey } from "@2do/api/agents-workspace";
import type { Task } from "@2do/api/plan";
import type { SideChat } from "@2do/api/chats";
import type { PlannerGoal } from "@2do/api/goals";
import { dayKey, dueDay, offsetDay, scheduleStart, timeRange } from "./calendar.ts";

export type Reference = {
  kind: "task" | "event" | "deadline" | "day" | "chat" | "goal" | "message";
  id: string;
  label: string;
  source?: { chat: string; generation: string; excerpt: string };
};
export type Mention = { start: number; end: number; reference: Reference };
export type Suggestion = Reference & { detail: string };
export const mentionKey = (r: Reference) => JSON.stringify([r.kind, r.source?.chat, r.source?.generation, r.id]);
const triggerBoundary = /[\s([{"'“‘]/u;

export function mentionAt(text: string, caret: number, mentions: readonly Mention[]) {
  const start = text.lastIndexOf("@", caret - 1);
  if (start < 0 || start >= caret || (start > 0 && !triggerBoundary.test(text[start - 1]))) return;
  if (mentions.some(m => m.start <= start && start < m.end)) return;
  const query = text.slice(start + 1, caret);
  if (!/[\r\n]/.test(query) && query.length <= 240) return { start, end: caret, query };
}

// Keep identities only for untouched text. The post-edit caret disambiguates
// edits beside identical labels, where a longest-common-prefix diff can lie.
export function rebaseMentions(before: string, after: string, caret: number, mentions: readonly Mention[]) {
  const delta = after.length - before.length;
  let start = 0;
  while (start < caret && start < before.length && before[start] === after[start]) start++;
  let end = before.length;
  while (end > start && end + delta > caret && before[end - 1] === after[end + delta - 1]) end--;
  return mentions.flatMap(m => {
    if (m.end <= start) return [m];
    if (m.start >= end) return [{ ...m, start: m.start + delta, end: m.end + delta }];
    return [];
  }).filter(m => (!m.start || triggerBoundary.test(after[m.start - 1])) && !/[\p{L}\p{M}\p{N}_]/u.test(after[m.end] ?? ""));
}

export function insertMention(text: string, mentions: readonly Mention[], range: { start: number; end: number }, option: Suggestion) {
  const { detail: _detail, ...reference } = option;
  const label = "@" + reference.label;
  const suffix = text.slice(range.end);
  const separator = !suffix || !/^[\s.,!?;:)}\]]/.test(suffix) ? " " : "";
  const next = text.slice(0, range.start) + label + separator + suffix;
  const end = range.start + label.length;
  const caret = end + separator.length;
  return {
    text: next,
    mentions: [...rebaseMentions(text, next, caret, mentions), { start: range.start, end, reference }].sort((a, b) => a.start - b.start),
    caret: caret + (!separator && suffix.startsWith(" ") ? 1 : 0),
  };
}

export function mentionContext(mentions: readonly Mention[]) {
  const refs = [...new Map(mentions.map(({ reference }) => [mentionKey(reference), reference])).values()];
  const scope = [...new Set(refs.flatMap(r => r.kind === "chat" ? [r.id] : r.source ? [r.source.chat] : []))];
  const records = [...new Set(refs.flatMap(r => {
    if (r.kind === "message" || r.kind === "chat") return [];
    return [recordScopeKey(r.kind === "day" || r.kind === "goal" ? r.kind : "task", r.id)];
  }))];
  return { scope, records, context: refs.length ? "Selected references " + JSON.stringify(refs) : undefined };
}

const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const monthFormat = new Intl.DateTimeFormat("en", { month: "long" });
const monthNames = Array.from({ length: 12 }, (_, i) => monthFormat.format(new Date(2000, i, 1)).toLowerCase());

function requestedDay(query: string, today: Date) {
  const term = query.trim().toLowerCase().replace(/^day\s+/, "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(term)) {
    const date = new Date(term + "T12:00:00");
    if (dayKey(date) === term) return date;
  }
  const named = /^([a-z]{3,})\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/.exec(term);
  if (!named) return;
  const month = monthNames.findIndex(name => name.startsWith(named[1]));
  if (month < 0) return;
  const date = new Date(Number(named[3] ?? today.getFullYear()), month, Number(named[2]));
  if (date.getMonth() === month) return date;
}

export function daySuggestions(today: Date, query: string): Suggestion[] {
  const offsets = [0, 1, -1, 2, 3, 4, 5, 6, 7];
  const dates = offsets.map(offset => offsetDay(today, offset));
  const date = requestedDay(query, today);
  if (date && !dates.some(d => dayKey(d) === dayKey(date))) dates.push(date);
  return dates.map((d, i) => ({
    kind: "day", id: dayKey(d), label: ["Today", "Tomorrow", "Yesterday"][i] ?? dayFormat.format(d),
    detail: i < 3 ? dayFormat.format(d) : dayKey(d),
  }));
}

export const sideChatFolder: Suggestion = {
  kind: "chat", id: "active-sides", label: "Active side chats", detail: "Find a conversation",
};

function chatSuggestion(chat: SideChat): Suggestion {
  const kind = chat.comment ? chat.comment.kind + " comment" : "Side chat";
  return { kind: "chat", id: chat.id, label: chat.title, detail: chat.archivedAt ? "Archived " + kind : kind };
}

export function matchesChatTitle(title: string, query: string) {
  const needle = query.trim().toLowerCase();
  let i = 0;
  for (const ch of title.toLowerCase()) if (ch === needle[i]) i++;
  return i === needle.length;
}

export function sideChatSuggestions(chats: SideChat[], query: string, messages: { chat: string; excerpt: string }[]): Suggestion[] {
  const active = chats.filter(chat => chat.archivedAt == null);
  const byId = new Map(active.map(chat => [chat.id, chat]));
  const matches = new Map(active.filter(chat => matchesChatTitle(chat.title, query))
    .map(chat => [chat.id, chatSuggestion(chat)]));
  for (const { chat: id, excerpt } of messages) {
    const chat = byId.get(id);
    if (chat && !matches.has(id)) matches.set(id, { ...chatSuggestion(chat), detail: excerpt });
  }
  return [...matches.values()];
}

export function plannerSuggestions(tasks: readonly Task[], chats: readonly SideChat[], goals: readonly PlannerGoal[]): Suggestion[] {
  const options: Suggestion[] = [
    sideChatFolder,
    { kind: "chat", id: "me", label: "Main chat", detail: "Conversation" },
    ...chats.map(chatSuggestion),
  ];
  for (const task of tasks) {
    const due = dueDay(task);
    const date = task.schedule ? dayKey(scheduleStart(task.schedule)) : task.currentDay;
    if (task.kind === "task" || !due) options.push({
      kind: task.kind, id: task.id, label: task.title,
      detail: [date, timeRange(task), task.status === "cancelled" ? "Cancelled" : task.completed && "Completed"].filter(Boolean).join(" · "),
    });
    if (due && !task.deadlineEventId) options.push({ kind: "deadline", id: task.id, label: task.title, detail: "Due " + due });
  }
  for (const g of goals) options.push({ kind: "goal", id: g.id, label: g.title, detail: g.targetDate ?? "" });
  return options;
}

export function matchingSuggestions(query: string, days: Suggestion[], planner: Suggestion[]) {
  const needle = query.trim().toLocaleLowerCase();
  const options = [...days, ...planner];
  if (!needle) {
    // Offer a mixed first screen even in notebooks with hundreds of tasks.
    const groups = (["day", "task", "chat", "event", "deadline", "goal"] as const)
      .map(kind => options.filter(o => o.kind === kind && o !== sideChatFolder));
    return [sideChatFolder, ...[0, 1, 2].flatMap(i => groups.flatMap(group => group[i] ? [group[i]] : []))];
  }
  const words = needle.split(/[\s,.]+/).filter(Boolean);
  return options.flatMap(option => {
    const label = option.label.toLocaleLowerCase();
    const haystack = [label, option.kind, option.kind + "s", option.detail, option.id].join(" ").toLocaleLowerCase();
    if (!words.every(w => haystack.includes(w))) return [];
    const score = label === needle ? 0 : label.startsWith(needle) ? 1 : label.includes(needle) ? 2 : 3;
    return [{ option, score }];
  }).sort((a, b) => a.score - b.score).slice(0, 24).map(match => match.option);
}
