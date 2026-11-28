import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { accessErrors, jsonBody, jsonErrors, jsonResponse, named } from "./responses.ts";
import { jsonLimits } from "./json-body.ts";
import type {AgentsWorkspace} from "../core/agents-workspace.ts";
import { desc, eq, isNull } from "drizzle-orm";
import { sideChats } from "../db/schema.ts";
import type { PlannerStore } from "../db/planner.ts";
import { chatList, chatModel, chatModelSettings, chatTitle, sideChat } from "../interfaces/chats.ts";

export const chatId = z.uuid();
const modelQuery = z.object({ chat: z.union([z.literal("me"), chatId]).optional() });
const modelResponse = { 200: jsonResponse(named(chatModelSettings, "ChatModelSettings")), ...accessErrors, ...jsonErrors };

export const chatOperations = {
  getChatModelSettings: createRoute({
    operationId: "getChatModelSettings", method: "get", path: "/api/chat-model-settings",
    summary: "Read the workspace default and optional conversation model override",
    request: { query: modelQuery }, responses: modelResponse,
  }),
  setChatModel: createRoute({
    operationId: "setChatModel", method: "put", path: "/api/chat-model-settings",
    summary: "Set the default or a conversation model. Null restores inheritance.",
    middleware: jsonLimits(),
    request: { query: modelQuery, body: jsonBody(z.strictObject({ model: chatModel.nullable() })) }, responses: modelResponse,
  }),
	listChats: createRoute({
		operationId: "listChats",
		"x-mcp": true,
		method: "get",
		path: "/api/chats",
		summary: "List active side chats, or the full directory with archive and activity metadata",
		request:{query:z.object({view:z.literal("directory").optional()})},
		responses: { 200: jsonResponse(named(chatList, "ChatList")), ...accessErrors },
	}),
	registerChat: createRoute({
		operationId: "registerChat",
		method: "put",
		path: "/api/chats/{id}",
		summary: "Register a side chat on its first message",
		middleware: jsonLimits(),
		request: { params: z.object({ id: chatId }), body: jsonBody(named(chatTitle, "ChatTitle")) },
		responses: { 200: jsonResponse(named(sideChat, "SideChat")), ...accessErrors, ...jsonErrors },
	}),
};

export function chatRoutes(db: PlannerStore,workspace:AgentsWorkspace) {
	const app = new OpenAPIHono();
  app.openapi(chatOperations.getChatModelSettings, c => c.json(workspace.modelSettings(c.req.valid("query").chat), 200));
  app.openapi(chatOperations.setChatModel, c => c.json(workspace.setModel(c.req.valid("query").chat, c.req.valid("json").model), 200));
  const basic={id:sideChats.id,title:sideChats.title,createdAt:sideChats.createdAt};
  app.openapi(chatOperations.listChats,c=>{
    if(!c.req.valid("query").view)return c.json(db.select(basic).from(sideChats).where(isNull(sideChats.archivedAt)).orderBy(desc(sideChats.createdAt),sideChats.id).all(),200);
    const stats=workspace.directoryStats();
    const rows=db.select().from(sideChats).all().map(chat=>({...chat,...stats.get(chat.id)}));
    return c.json(rows.sort((a,b)=>(b.lastActivity?Date.parse(b.lastActivity):b.createdAt)-(a.lastActivity?Date.parse(a.lastActivity):a.createdAt)||a.id.localeCompare(b.id)),200);
  });
	app.openapi(chatOperations.registerChat, (c) => {
		const { id } = c.req.valid("param");
		const { title } = c.req.valid("json");
		db.insert(sideChats).values({ id, title, createdAt: Date.now() }).onConflictDoNothing().run();
		return c.json(db.select(basic).from(sideChats).where(eq(sideChats.id, id)).get()!, 200);
	});
	return app;
}
