import { expect, it } from "vite-plus/test";
import type { Task } from "@2do/api/plan";
import type { PlannerGoal } from "@2do/api/goals";
import {
  daySuggestions, insertMention, matchingSuggestions, mentionAt, mentionContext, plannerSuggestions,
  rebaseMentions, sideChatFolder, sideChatSuggestions, type Mention, type Suggestion,
} from "./chat-mentions.ts";

const today = new Date(2026, 10, 30);
const task: Task = {
  id: "task-id", kind: "task", title: "Send brief", status: "planned", completed: false, due: { type: "day", date: "2026-12-02" },
  revision: 1, durationMinutes: null, parentId: null, schedule: null,
};
const goal: PlannerGoal = {
  id: "goal-id", title: "Ship notebook", targetDate: null, nextCheckIn: null, manualAchievement: false,
  timeZone: "UTC", dailyMetric: null, subtype: null, revision: "rev", achieved: false, progress: null, links: [], checkIns: [],
};
const planner = plannerSuggestions([
  task,
  { ...task, id: "demo", kind: "event", title: "Team demo", due: null },
  { ...task, id: "cutoff", kind: "event", title: "Submission cutoff" },
], [{ id: "side", title: "Release prep", createdAt: 0 }], [goal]);
const search = (q: string) => matchingSuggestions(q, daySuggestions(today, q), planner);
const ref: Suggestion = { id: task.id, kind: "task", label: task.title, detail: "" };

it("offers a mixed first screen and filters titles, types, multiword names, and days", () => {
  expect(new Set(search("").map(s => s.kind))).toEqual(new Set(["day", "chat", "task", "deadline", "event", "goal"]));
  expect(search("side chat Release")[0].id).toBe("side");
  expect(search("main")[0].id).toBe("me");
  expect(search("event demo")[0].id).toBe("demo");
  expect(search("deadlines").map(r => r.id)).toEqual(["task-id", "cutoff"]);
  expect(search("goal ship")[0].id).toBe("goal-id");
  expect(search("2028-02-29")[0].id).toBe("2028-02-29");
  expect(search("February 29, 2028")[0].id).toBe("2028-02-29");
  expect(search("2027-02-29")).toEqual([]);
  expect(search("tomorrow")[0].id).toBe("2026-12-01");
});

it("completes only the active fragment and leaves the caret ready to continue", () => {
  const text = "Compare @send br with tomorrow";
  const range = mentionAt(text, text.indexOf(" with"), [])!;
  expect(range.query).toBe("send br");
  const picked = insertMention(text, [], range, ref);
  expect(picked.text).toBe("Compare @Send brief with tomorrow");
  expect(picked.caret).toBe(picked.text.indexOf("with"));
  expect(mentionAt(picked.text, picked.caret, picked.mentions)).toBeUndefined();
  expect(mentionAt("me@example.com", 14, [])).toBeUndefined();
  expect(mentionAt("@one\ntwo", 8, [])).toBeUndefined();
});

it("keeps exact identities through edits around duplicate titles and unbinds overwritten mentions", () => {
  const a: Mention = { start: 0, end: 5, reference: { kind: "chat", id: "a", label: "Same" } };
  const b: Mention = { start: 6, end: 11, reference: { ...a.reference, id: "b" } };
  const text = "@Same @Same";
  expect(rebaseMentions(text, "@Same", 0, [a, b])).toEqual([{ ...b, start: 0, end: 5 }]);
  expect(rebaseMentions(text, "@Same", 5, [a, b])).toEqual([a]);
  expect(rebaseMentions(text, "Re: " + text, 4, [a, b])).toEqual([
    { ...a, start: 4, end: 9 }, { ...b, start: 10, end: 15 },
  ]);
  expect(rebaseMentions(text, "@Save @Same", 4, [a, b])).toEqual([b]);
  expect(rebaseMentions("@Same", "@Sameness", 9, [a])).toEqual([]);
});

it("serializes selected records and grants only the referenced conversations, including message sources", () => {
  const chat = search("main")[0], day = search("tomorrow")[0];
  const message: Suggestion = {
    kind: "message", id: "msg-3", label: "Project status", detail: "Release prep",
    source: { chat: "side", generation: "2", excerpt: "Project status" },
  };
  const references = [ref, day, chat, message, chat].map(reference => ({ start: 0, end: 1, reference }));
  const { scope, records, context } = mentionContext(references);
  expect(scope).toEqual(["me", "side"]);
  expect(records).toEqual(["task/" + ref.id, "day/" + day.id]);
  for (const id of [ref.id, day.id, chat.id, message.id, "side"]) expect(context).toContain(JSON.stringify(id));
  expect(mentionContext([])).toEqual({ context: undefined, scope: [], records: [] });
});

it("searches active conversations by title or message text and inserts only the chosen chat", () => {
  const chats = [
    { id: "one", title: "Vienna train routes", createdAt: 1 },
    { id: "two", title: "Trip budget", createdAt: 2 },
    { id: "old", title: "Vienna archive", createdAt: 3, archivedAt: 4 },
  ];
  const messages = ["two", "two", "old", "me"].map(chat => ({ chat, excerpt: "Vienna ticket" }));
  expect(search("")[0]).toBe(sideChatFolder);
  expect(sideChatSuggestions(chats, "", []).map(c => c.id)).toEqual(["one", "two"]);
  const options = sideChatSuggestions(chats, "Vienna", messages);
  expect(options.map(c => c.id)).toEqual(["one", "two"]);
  const picked = insertMention("Ask @Vienna next", [], { start: 4, end: 11 }, options[1]);
  expect(picked.text).toBe("Ask @Trip budget next");
  expect(mentionContext(picked.mentions).scope).toEqual(["two"]);
});
