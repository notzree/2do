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
  },{...env,LOCAL_PLANNER:"enabled"});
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
