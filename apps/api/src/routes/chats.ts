import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { accessErrors, jsonBody, jsonErrors, jsonResponse, named } from "./responses.ts";
import { jsonLimits } from "./json-body.ts";
import type {AgentsWorkspace} from "../core/agents-workspace.ts";
import { and, desc, eq, isNull, lte } from "drizzle-orm";
import { openingTitle } from "../core/chat-titles.ts";
import type { CommitTaskWrite } from "../interfaces/database.ts";
import { chatTitleJobs, sideChats } from "../db/schema.ts";
import { tasks } from "../db/schema.ts";
import { PlannerError } from "../core/planner-error.ts";
import type { PlannerStore } from "../db/planner.ts";
import { chatList, chatModel, chatModelSettings, registerChat, sideChat, commentMarkers, commentTarget } from "../interfaces/chats.ts";

export const chatId = z.uuid();
const modelQuery = z.object({ chat: z.union([z.literal("me"), chatId]).optional() });
const modelResponse = { 200: jsonResponse(named(chatModelSettings, "ChatModelSettings")), ...accessErrors, ...jsonErrors };

export const chatOperations = {
  notebookComments: createRoute({
    operationId:"notebookComments", method:"post", path:"/api/notebook-comments",
    summary:"Find side chats and proposal markers on visible tasks and notebook days",
    middleware:jsonLimits(), request:{ body:jsonBody(z.strictObject({targets:z.array(commentTarget).min(1).max(128)})) },
    responses:{200:jsonResponse(commentMarkers),...accessErrors,...jsonErrors},
  }),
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
		request: { params: z.object({ id: chatId }), body: jsonBody(named(registerChat, "RegisterChat")) },
		responses: { 200: jsonResponse(named(sideChat, "SideChat")), ...accessErrors, ...jsonErrors },
	}),
};

export function chatRoutes(db: PlannerStore,workspace:AgentsWorkspace, commit: CommitTaskWrite) {
	const app = new OpenAPIHono();
  app.openapi(chatOperations.notebookComments,c => c.json(workspace.comments.markers(c.req.valid("json").targets),200));
  app.openapi(chatOperations.getChatModelSettings, c => c.json(workspace.modelSettings(c.req.valid("query").chat), 200));
  app.openapi(chatOperations.setChatModel, c => c.json(workspace.setModel(c.req.valid("query").chat, c.req.valid("json").model), 200));
  const basic={id:sideChats.id,title:sideChats.title,createdAt:sideChats.createdAt};
  app.openapi(chatOperations.listChats,c=>{
    if(!c.req.valid("query").view)return c.json(db.select(basic).from(sideChats).where(isNull(sideChats.archivedAt)).orderBy(desc(sideChats.createdAt),sideChats.id).all(),200);
    const stats=workspace.directoryStats();
    const rows=db.select().from(sideChats).all().map(chat=>({...chat,...stats.get(chat.id)}));
    return c.json(rows.sort((a,b)=>(b.lastActivity?Date.parse(b.lastActivity):b.createdAt)-(a.lastActivity?Date.parse(a.lastActivity):a.createdAt)||a.id.localeCompare(b.id)),200);
  });
	app.openapi(chatOperations.registerChat, async (c) => {
		const { id } = c.req.valid("param");
		const input = c.req.valid("json");
    const comment = "title" in input ? input.comment : undefined;
    return c.json(await commit(() => {
      const family = comment?.kind === "proposal" ? workspace.comments.family(comment.itemId) : [];
      const existing = family.map(item => workspace.comments.owner(item)).find(Boolean);
      const chatId = existing ?? id;
      const read = () => db.select().from(sideChats).where(eq(sideChats.id,chatId)).get();
      const saved = read();
      if (saved && !existing && JSON.stringify(saved.comment ?? null) !== JSON.stringify(comment ?? null))
        throw new PlannerError(409,"This conversation belongs to another discussion.");
      if (!saved) {
        if (comment?.kind === "task" && !db.select({id:tasks.id}).from(tasks).where(eq(tasks.id,comment.taskId)).get())
          throw new PlannerError(404,"Task unavailable.");
        const title = "openingMessage" in input ? openingTitle(input.openingMessage) : input.title;
        db.insert(sideChats).values({id:chatId,title,createdAt:Date.now(),comment}).run();
        if ("openingMessage" in input)
          db.insert(chatTitleJobs).values({chat: chatId, opening: input.openingMessage, due: Date.now()}).run();
      }
      for (const item of family) {
        workspace.link(chatId,item);
        workspace.comments.bind(chatId,item);
      }
      const chat = saved ?? read()!;
      const pending = db.select({chat: chatTitleJobs.chat}).from(chatTitleJobs).where(and(eq(chatTitleJobs.chat, chatId), lte(chatTitleJobs.due, Date.now() + 60_000))).get();
      return {id:chat.id,title:chat.title,createdAt:chat.createdAt,...(pending && {titlePending:true}),...(chat.comment && {comment:chat.comment})};
    }),200);
	});
	return app;
}
