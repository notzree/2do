import { env, runInDurableObject, abortAllDurableObjects } from "cloudflare:test";
import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import { expect, it, vi } from "vite-plus/test";
import { WorkspaceDelivery } from "../src/core/workspace-delivery.ts";
import { gmailAgentConnectionName, seal } from "../src/connectors/auth.ts";
import type { ConnectorEnv } from "../src/connectors/connection.ts";
import { inboxItem } from "../src/interfaces/agent-inbox.ts";
import type { ElicitationReply } from "../src/interfaces/elicitation.ts";

const answers = [
  { action: "accept", values: { approval_choice: "ALLOW_ONCE" } },
  { action: "accept", values: { approval_choice: "ALLOW_RESOURCE_ALWAYS" } },
  { action: "accept", values: { approval_choice: "DENY_ONCE" } },
  { action: "decline" }, { action: "cancel" },
] satisfies ElicitationReply[];

it.each([
  ...answers.map(reply => ({ reply, reconnect: false, invalidState: false })),
  { reply: answers[0], reconnect: true, invalidState: false },
  { reply: answers[0], reconnect: false, invalidState: true },
])(
  "resumes the bound Google read after eviction, with decision $reply, reconnect=$reconnect and invalidState=$invalidState", async ({ reply, reconnect, invalidState }) => {
    const bindings = env as unknown as ConnectorEnv;
    const owner = "gmail-test:" + crypto.randomUUID();
    let planner = bindings.USER_PLANNER.getByName(owner);
    let mail = bindings.GOOGLE_CONNECTION.getByName(gmailAgentConnectionName(planner.id.toString()));
    const generation = crypto.randomUUID();
    await runInDurableObject(mail, async (_, ctx) => {
      ctx.storage.kv.put("grant", { kind: "gmail", planner: planner.id.toString(),
        token: await seal("refresh", bindings.GOOGLE_TOKEN_KEY!, mail.id.toString()),
        agentSearch: true, agentClient: bindings.GMAIL_AGENT_CLIENT_ID,
        email: "fixture@example.com", generation });
    });
    await planner.setGmailAgentGrant(generation);
    const discovery = createMcpHandler(() => new Server({ name: "gmail", version: "1" }, { capabilities: { tools: {} } }));
    const calls: string[] = [];
    const deliveries = vi.spyOn(WorkspaceDelivery.prototype, "admit").mockResolvedValue({
      submissionId: "test", uid: "test", acceptedAt: new Date().toISOString(),
    });
    let messagesListed = 0;
    const accepted = reply.values?.approval_choice?.startsWith("ALLOW_") ?? false;
    const opaque = '{"requestBinding":"opaque-fixture","elicitationId":"123"}';
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = new Request(input, init);
      const host = new URL(req.url).hostname;
      if (host === "oauth2.googleapis.com")
        return Response.json({ access_token: "fixture", expires_in: 3600, token_type: "Bearer" });
      if (host !== "gmailmcp.googleapis.com") {
        messagesListed++;
        if (new URL(req.url).searchParams.get("pageToken") === "next-fixture") return Response.json({});
        return Response.json({ nextPageToken: "next-fixture", messages: [{ id: "selected", threadId: "matching" }, { id: "wrong", threadId: "outside" }] });
      }
      const raw = await req.text();
      const data = JSON.parse(raw) as { method: string; id: number; params: {
        name: string; arguments: unknown; _meta: Record<string, unknown>; requestState?: string; inputResponses?: unknown;
      } };
      expect(req.method).toBe("POST");
      expect(new URL(req.url).pathname).toBe("/mcp/v1");
      expect(req.headers.get("Authorization")).toBe("Bearer fixture");
      expect(req.headers.get("Content-Type")).toContain("application/json");
      expect(req.headers.get("Accept")).toContain("application/json");
      expect(req.headers.get("Accept")).toContain("text/event-stream");
      expect(req.headers.get("MCP-Protocol-Version")).toBe("2026-07-28");
      if (data.method !== "tools/call") {
        expect(data.method).toBe("server/discover");
        return discovery.fetch(new Request(req.url, {method: req.method, headers: req.headers, body: raw}));
      }
      const params = data.params;
      expect(params._meta["io.modelcontextprotocol/protocolVersion"]).toBe("2026-07-28");
      expect(params._meta["io.modelcontextprotocol/clientInfo"]).toEqual({ name: "twodo", version: "1.0.0" });
      expect(params._meta["io.modelcontextprotocol/clientCapabilities"]).toMatchObject({ elicitation: { form: {} } });
      calls.push(params.name);
      const complete = (value: unknown, isError = false) => Response.json({ jsonrpc: "2.0", id: data.id,
        result: { resultType: "complete", isError, content: [{ type: "text", text: JSON.stringify(value) }] } });
      if (params.name === "search_threads") {
        const event = await complete({ threads: [{ id: "matching" }] }).text();
        return new Response("event: message\ndata: " + event + "\n\n", {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      expect(params.arguments).toEqual({ messageId: "selected", messageFormat: "MINIMAL" });
      if (!params.inputResponses) return Response.json({ jsonrpc: "2.0", id: data.id, result: {
        resultType: "input_required", requestState: opaque, inputRequests: { approval_choice: {
          method: "elicitation/create", params: { mode: "form", message: "Allow twodo to read this message?",
            requestedSchema: { type: "object", required: ["approval_choice"], properties: {
              approval_choice: { type: "string", title: "Choose", enum: ["ALLOW_ONCE","ALLOW_RESOURCE_ALWAYS","DENY_ONCE"],
                enumNames: ["Allow once","Always allow this message","Don't allow"] },
            } },
          },
        } },
      } });
      expect(params.requestState).toBe(opaque);
      expect(params.inputResponses).toEqual({ approval_choice: { action: reply.action,
        ...("values" in reply && { content: reply.values }) } });
      if (invalidState) return Response.json({ jsonrpc: "2.0", id: data.id,
        error: { code: -32602, message: "Invalid request binding" } });
      return complete({ id: "selected", subject: "Private fixture subject" }, !accepted);
    });
    try {
      const context = { generation, workflow: crypto.randomUUID(), turn: crypto.randomUUID(), page: 0 };
      const scope = { explicit: true, query: "fixture", quote: "Find fixture email", thread: false, body: false };
      await runInDurableObject(planner, (_, ctx) => ctx.storage.kv.put("agent:routing-owner", owner));
      await runInDurableObject(mail, (_, ctx) => ctx.storage.kv.put("history-search", {
        turn: context.turn, generation, scope, pages: [], expires: Date.now() + 600000,
      }));
      const card = await runInDurableObject(mail, async c =>
        inboxItem.parse(await c.historyRequest("Find fixture email", context.turn, "", 0, generation)));
      await mail.closeHistoryTurn(context.turn);
      expect(card.title).toContain("get_message");
      expect(card.elicitation).toMatchObject({ mode: "form", fields: [{ optionLabels: ["Allow once","Always allow this message","Don't allow"] }] });
      expect(JSON.stringify(card)).not.toContain("requestBinding");
      const saved = await runInDurableObject(planner, (_, ctx) =>
        JSON.parse(ctx.storage.sql.exec<{document: string}>("SELECT document FROM agent_inbox WHERE id=?", card.id).one().document).continuation);
      const original = { kind: "question" as const, view: card.elicitation!, continuation: saved };
      expect(inboxItem.parse(await planner.publishGmailQuestion(undefined, original)).id).toBe(card.id);
      expect(inboxItem.parse(await planner.publishGmailQuestion(owner, original)).id).toBe(card.id);
      expect(inboxItem.parse(await planner.publishGmailQuestion(original)).id).toBe(card.id);
      await abortAllDurableObjects();
      planner = bindings.USER_PLANNER.getByName(owner);
      mail = bindings.GOOGLE_CONNECTION.getByName(gmailAgentConnectionName(planner.id.toString()));
      if (reconnect) await runInDurableObject(mail, (_, ctx) => ctx.storage.kv.delete("grant"));
      const url = "https://planner.internal/api/agent/inbox/" + card.id;
      const answer = () => planner.fetch(url + "/decision", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "answer", version: card.version, elicitation: reply }) });
      expect((await answer()).status).toBe(200);
      await runInDurableObject(planner, p => p.alarm());
      const result = await (await planner.fetch(url)).json<Record<string, unknown>>();
      expect(result.status).toBe(reconnect || invalidState ? "failed" : "answered");
      if (invalidState) expect(result.body).toContain("could not validate the saved approval");
      expect(JSON.stringify(result)).not.toContain("Private fixture subject");
      if (!reconnect && !invalidState) {
        expect(result.answer).toContain(accepted ? "1 matching" : "declined or canceled");
        const stored = await runInDurableObject(planner, (_, ctx) => JSON.parse(
          ctx.storage.sql.exec<{ document: string }>("SELECT document FROM agent_inbox WHERE id = ?", card.id).one().document
        ));
        if (accepted) {
          const otherTurn = await runInDurableObject(mail, c =>
            c.historyRequest("", "other-turn", "", 1, generation).catch((e: Error) => e.message));
          expect(otherTurn).toBe("Invalid Gmail result page.");
          expect(await mail.historyRequest("", context.turn, "", 1, generation)).toMatchObject({ messages: [], more: false });
          await runInDurableObject(planner, p => p.alarm());
          expect(deliveries).toHaveBeenCalledWith(owner, "me", expect.objectContaining({
            message: expect.objectContaining({ type: "gmail_search_result", body: expect.stringContaining("Private fixture subject"),
              attributes: expect.objectContaining({ mailTurn: context.turn, mailPage: "1" }) }),
          }), true);
          const payload = deliveries.mock.calls.find(([who, where, input]) => who === owner && where === "me" &&
            typeof input.message === "object" && input.message.kind === "signal" &&
            input.message.type === "gmail_search_result")?.[2].message;
          if (!payload || typeof payload === "string" || payload.kind !== "signal") throw new Error("Missing mail result");
          expect(JSON.parse(payload.body)).toMatchObject({ messages: [{ id: "selected" }], nextPage: 1 });
        } else expect(stored.mailResult).toBeUndefined();
        expect(stored.continuation).toBeUndefined();
        expect((await answer()).status).toBe(200);
      }
      expect(calls).toEqual(reconnect ? ["search_threads","get_message"] : ["search_threads","get_message","get_message"]);
      expect(messagesListed).toBe(!reconnect && !invalidState && accepted ? 2 : 1);
    } finally { fetchSpy.mockRestore(); deliveries.mockRestore(); }
  },
);
