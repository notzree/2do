import type { UserPlanner } from "../src/user-planner.ts";
import { ChatTitles, generateChatTitle, openingTitle } from "../src/core/chat-titles.ts";
import { WorkersAiError } from "../src/workers-ai.ts";
import { env, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import { plannerOwner, sideConversation } from "../src/agents/chat-identity.ts";
import { chatList, chatModel, chatModelSettings, defaultChatModel, sideChat } from "../src/interfaces/chats.ts";
import { AgentsWorkspace } from "../src/core/agents-workspace.ts";
import { calendarFromMessage } from "../src/agents/chat-calendar.ts";
import { chatProvider } from "../src/agents/chat-provider.ts";
import { orderCopilotToolDefinitions } from "../src/mcp/copilot-catalog.ts";

it("registers every selectable model with a tool-call history format accepted by Workers AI", () => {
  const provider = chatProvider({ run: async () => { throw new Error("Unexpected inference"); } });
  const models = new Map(provider.getModels().map(model => [model.id, model]));
  for (const id of chatModel.options)
    expect(models.get(id)?.compat, id).toMatchObject({ requiresNonNullAssistantContent: true });
});

it("keeps established tool definitions in order and appends newly discovered definitions", () => {
  const workspace = { type: "function", function: { name: "showWorkspace", parameters: { type: "object" } } };
  const search = { type: "function", function: { name: "mcp__planner__searchTasks" } };
  const gmail = { type: "function", function: { name: "mcp__gmail__readRequestedGmail" } };
  const remember = { type: "function", function: { name: "rememberPreference" } };
  const added = { type: "function", name: "newTool" };
  const request = [workspace, remember, added, search, gmail];
  expect(orderCopilotToolDefinitions(request)).toEqual([workspace, search, gmail, remember, added]);
  expect(request).toEqual([workspace, remember, added, search, gmail]);
});

it("registers a side chat once and scopes the directory and conversation to its owner", async () => {
	const id = crypto.randomUUID();
	const owner = "https://example.cloudflareaccess.com/user:with/separators";
	const alice = env.USER_PLANNER.getByName(owner);
	const bob = env.USER_PLANNER.getByName("another-user");
	const path = "https://test/api/chats";
	const register = async (title: string) =>
		sideChat.parse(
			await (
				await alice.fetch(path + "/" + id, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ title }),
				})
			).json(),
		);

	const chat = await register("Trip planning");
	expect(await register("Retry")).toEqual(chat);
	expect(chatList.parse(await (await alice.fetch(path)).json())).toEqual([chat]);
	expect(await (await bob.fetch(path)).json()).toEqual([]);
	expect(plannerOwner(owner)).toBe(owner);
	expect(plannerOwner(sideConversation(owner, id))).toBe(owner);
	expect(sideConversation(owner, id)).not.toBe(sideConversation("another-user", id));
});

it("reserves Flue signals for internal authenticated dispatch",async () => {
  const {default:app}=await import("../src/app.ts");
  const response=await app.request("http://localhost/api/agents/copilot/me",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({kind:"signal",type:"inbox_result",body:"approved"})
  },{...env,APP_ENV:"development"});
  expect(response.status).toBe(400);
});

it("persists account defaults and chat overrides and pins a model to each admitted turn", async () => {
  const planner = env.USER_PLANNER.getByName(crypto.randomUUID());
  const other = env.USER_PLANNER.getByName(crypto.randomUUID());
  const side = crypto.randomUUID();
  const url = "https://test/api/chat-model-settings";
  const read = async (chat?: string) => chatModelSettings.parse(
    await (await planner.fetch(url + (chat ? "?chat=" + chat : ""))).json(),
  );
  const write = (model: string | null, chat?: string) => planner.fetch(url + (chat ? "?chat=" + chat : ""), {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model }),
  });
  const gemma = chatModel.enum["Gemma 4 26B"], granite = chatModel.enum["Granite 4.0 H Micro"];
  const turn = crypto.randomUUID();
  const admit = (chat: string, key: string) => runInDurableObject(planner, (_, state) =>
    new AgentsWorkspace(state.storage.sql).grant(chat, key, []));
  expect(await read("me")).toEqual({ defaultModel: defaultChatModel, override: null });
  expect((await write(gemma)).status).toBe(200);
  expect((await write(granite, side)).status).toBe(200);
  expect(await admit("me", turn)).toBe(gemma);
  expect(await admit(side, turn)).toBe(granite);
  expect((await write(defaultChatModel)).status).toBe(200);
  expect((await write(null, side)).status).toBe(200);
  expect(await admit("me", turn)).toBe(gemma);
  expect(await admit(side, turn)).toBe(granite);
  expect(await admit(side, crypto.randomUUID())).toBe(defaultChatModel);
  expect((await write("unknown-model", "me")).status).toBe(400);
  expect((await write(gemma, "default")).status).toBe(400);
  await write(granite);
  expect(await (await other.fetch(url)).json()).toEqual({ defaultModel: defaultChatModel, override: null });
  for (const model of ["", " " + granite]) {
    expect(calendarFromMessage(`[2do turn ${turn}${model}]\n[Planner date 2026-11-28, America/Toronto]\n\nHello`))
      .toEqual({ date: "2026-11-28", timeZone: "America/Toronto" });
  }
});

it("queues one automatic title per new independent chat and honors manual renames during inference", async () => {
  const planner = (env.USER_PLANNER as unknown as DurableObjectNamespace<UserPlanner>).getByName(crypto.randomUUID());
  const base = "https://test/api/chats";
  const write = async (id: string, method: string, body: object) => {
    const res = await planner.fetch(base + "/" + id, {
      method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    return sideChat.parse(await res.json());
  };
  const directory = async () => chatList.parse(await (await planner.fetch(base + "?view=directory")).json());
  const openingMessage = "Can you help me plan a weekend train trip from Vienna to Zurich?";
  const first = crypto.randomUUID();
  const initial = await write(first, "PUT", { openingMessage });
  expect(initial.titlePending).toBe(true);
  expect(await write(first, "PUT", { openingMessage: "A retry" })).toEqual(initial);
  const process = (generate: (opening: string, instance: UserPlanner) => Promise<string>) => runInDurableObject(planner, async (instance, state) => {
    // An automatic alarm can already have scheduled a retry in the binding-free test worker.
    state.storage.sql.exec("UPDATE chat_title_job SET due=0");
    const titles = new ChatTitles(state.storage.sql);
    await titles.process(async write => state.storage.transactionSync(write), opening => generate(opening, instance));
  });
  await process(async () => { throw new WorkersAiError("test", 429, '{"internalCode":4006}'); });
  await runInDurableObject(planner, (_, state) => {
    const midnight = new Date();
    midnight.setUTCHours(24, 0, 0, 0);
    expect(new ChatTitles(state.storage.sql).nextDue()).toBe(midnight.getTime());
  });
  expect((await directory())[0].titlePending).toBeUndefined();
  await process(async opening => {
    expect(opening).toBe(openingMessage);
    return "Vienna to Zurich by train";
  });
  expect((await directory())[0]).toMatchObject({id: first, title: "Vienna to Zurich by train"});
  expect((await directory())[0].titlePending).toBeUndefined();
  const second = crypto.randomUUID();
  await write(second, "PUT", { openingMessage });
  await process(async (_, instance) => {
    const rename = await instance.fetch(new Request(base + "/" + second, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({title: "My itinerary"}),
    }));
    expect(rename.status).toBe(200);
    return "Late automatic title";
  });
  expect((await directory()).find(c => c.id === second)?.title).toBe("My itinerary");
  await write(first, "PUT", { openingMessage });
  expect((await directory()).some(c => c.titlePending)).toBe(false);
});


it("turns the model response into a sidebar title and provides a readable immediate title", async () => {
  const opening = "Could you help me compare train routes between Vienna and Zurich?";
  const title = await generateChatTitle({run: async (_model, input) => {
    expect(input).toMatchObject({ messages: [expect.anything(), { role: "user", content: opening }] });
    return Response.json({response: '"Vienna to Zurich by rail"'});
  }}, opening);
  expect(title).toBe("Vienna to Zurich by rail");
  expect(openingTitle(opening)).toBe("Compare train routes between Vienna and Zurich");
});
