import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { env } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import { preferenceFromMessage } from "../src/agents/memory-tools.ts";
import { copilotPlannerTools } from "../src/mcp/copilot-catalog.ts";
import { plannerConnection, setAgentTurn } from "../src/mcp/connection.ts";
import type { UserPlanner } from "../src/user-planner.ts";

const planners = env.USER_PLANNER as DurableObjectNamespace<UserPlanner>;
const request = (planner: DurableObjectStub<UserPlanner>, path: string, method = "GET", body?: object) =>
  planner.fetch("https://planner.test/api/" + path, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });

it("keeps MCP discovery stable during acknowledgement signals and blocks execution", async () => {
  const owner = crypto.randomUUID();
  const planner = planners.getByName(owner);
  const connection = plannerConnection(planners, owner, owner, copilotPlannerTools);
  const client = new Client({ name: "acknowledgement-catalog-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { fetch: connection.fetch }));
  try {
    setAgentTurn(owner, { submission: "before", origin: "chat" });
    const before = await client.listTools();
    setAgentTurn(owner, { submission: "gmail_attention", acknowledgementsOnly: true });
    expect(await client.listTools()).toEqual(before);
    for (const name of ["createTask", "searchTasks", "readDayPlanningContext"]) {
      expect(await client.callTool({ name, arguments: {} })).toMatchObject({
        isError: true,
        content: [{ type: "text", text: "This turn can only acknowledge the update." }],
      });
    }
    expect(await (await request(planner, "tasks")).json()).toMatchObject({ tasks: [] });
  } finally {
    setAgentTurn(owner, undefined);
    await client.close();
  }
});

it("shares preferences across an owner's chats, supports editing and forgetting, and rejects repeat captures", async () => {
  const planner = planners.getByName(crypto.randomUUID());
  const other = planners.getByName(crypto.randomUUID());
  const side = crypto.randomUUID();
  expect((await request(planner, "chats/" + side, "PUT", { title: "Side" })).ok).toBe(true);
  const source = { chat: "me" as const, submission: crypto.randomUUID(), mode: "explicit" as const };
  const preference = { topic: "schedule" as const, text: "I prefer deep work before noon." };
  const saved = await planner.saveAgentPreference(preference, source);
  expect(saved.status).toBe("saved");
  if (saved.status !== "saved") throw new Error("Expected preference to save.");
  expect((await planner.recallAgentPreferences("schedule")).preferences).toHaveLength(1);
  expect((await other.recallAgentPreferences("schedule")).preferences).toEqual([]);
  expect((await planner.recallAgentPreferences("communication")).preferences).toEqual([]);
  expect((await request(planner, "agents/memory")).status).toBe(200);
  const another = { topic: "work" as const, text: "I usually plan in writing." };
  const automatic = { chat: side, submission: crypto.randomUUID(), mode: "automatic" as const };
  expect(await planner.saveAgentPreference(another, automatic)).toMatchObject({ status: "off" });
  expect((await request(planner, "agents/memory/settings", "PUT", { automatic: true })).status).toBe(200);
  expect(await planner.saveAgentPreference(another, automatic)).toMatchObject({
    status: "saved", preference: { source: { chat: side, mode: "automatic" } },
  });
  const path = "agents/memory/" + saved.preference.id;
  expect((await request(planner, path, "PATCH", { ...preference, text: "I prefer deep work after breakfast." })).status).toBe(200);
  expect((await planner.recallAgentPreferences("schedule")).preferences[0].text).toContain("breakfast");
  expect((await request(planner, path, "DELETE")).status).toBe(204);
  expect(await planner.saveAgentPreference(preference, source)).toMatchObject({ status: "handled" });
  expect((await planner.recallAgentPreferences("schedule")).preferences).toEqual([]);
});

it("accepts authored standing preferences and excludes temporary or quoted text", () => {
  const text = "I prefer deep work before noon.";
  expect(preferenceFromMessage("Remember that " + text)).toEqual({ text, mode: "explicit" });
  expect(preferenceFromMessage(text)).toEqual({ text, mode: "automatic" });
  expect(preferenceFromMessage('Someone wrote: "' + text + '"')).toBeUndefined();
  expect(preferenceFromMessage("Please remember")).toBeUndefined();
  expect(preferenceFromMessage("I prefer to work before noon tomorrow.")).toBeUndefined();
});

it("serves bounded day context through private MCP using the actual local day and unfinished prerequisites", async () => {
  const owner = crypto.randomUUID();
  const planner = planners.getByName(owner);
  await planner.saveAgentPreference({ topic: "schedule", text: "I prefer deep work before noon." },
    { chat: "me", mode: "explicit", submission: crypto.randomUUID() });
  await planner.saveAgentPreference({ topic: "communication", text: "Use short summaries." },
    { chat: "me", mode: "explicit", submission: crypto.randomUUID() });
  const create = async (body: object) => {
    const res = await request(planner, "tasks", "POST", body);
    expect(res.status).toBe(201);
    return res.json<{ id: string }>();
  };
  const blocked = await create({ title: "Book venue", schedule: { type: "day", date: "2026-03-08" } });
  const blocker = await create({ title: "Confirm dates" });
  await create({ title: "Late call", kind: "event", schedule: { type: "fixed", start: "2026-03-09T03:30:00Z", end: "2026-03-09T03:45:00Z" } });
  await create({ title: "Next day", kind: "event", schedule: { type: "fixed", start: "2026-03-09T04:00:00Z", end: "2026-03-09T04:15:00Z" } });
  expect((await request(planner, "dependencies/" + blocker.id + "/" + blocked.id, "PUT")).ok).toBe(true);
  const client = new Client({ name: "day-context-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL("https://planner.test/mcp"), {
    fetch: (input, init) => {
      const req = new Request(input, init);
      req.headers.set("x-2do-agent-chat", encodeURIComponent(owner));
      return planner.fetch(req);
    },
  }));
  try {
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(copilotPlannerTools));
    expect(names).toContain("listTasks");
    const priorities = await client.callTool({ name: "readPriorities", arguments: { timeZone: "America/Toronto" } });
    expect(priorities.isError).toBeFalsy();
    const next = priorities.content?.[0];
    if (next?.type !== "text") throw new Error("Expected a priority snapshot");
    expect(JSON.parse(next.text)).toMatchObject({
      ready: expect.arrayContaining([expect.objectContaining({id:blocker.id})]),
      blocked: expect.arrayContaining([expect.objectContaining({id:blocked.id,blocker:"Confirm dates"})]),
    });
    const result = await client.callTool({ name: "readDayPlanningContext", arguments: { date: "2026-03-08", timeZone: "America/Toronto" } });
    expect(result.isError).toBeFalsy();
    const content = result.content?.[0];
    if (content?.type !== "text") throw new Error("Expected a JSON tool result");
    const page = JSON.parse(content.text);
    expect(page.tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: "Book venue", blockedBy: [{ id: blocker.id, title: "Confirm dates" }] }),
      expect.objectContaining({ title: "Late call" }),
    ]));
    expect(page.tasks).toHaveLength(2);
    expect(page.preferences).toEqual(["I prefer deep work before noon."]);
    expect(page.nextCursor).toBeNull();
  } finally {
    await client.close();
  }
});
