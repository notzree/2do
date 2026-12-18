import { legacyNotebook, legacyResponse } from "./routes/legacy-planner.ts";
import { sharedDayGateway } from "./routes/shared-day-gateway.ts";
import { bodyLimit } from "hono/body-limit";
import type { FlueConversationMessage } from "@flue/sdk";
import { hasWorkspaceCall } from "./agents/device-receipt.ts";
import { connectors } from "./connectors/router.ts";
import { stableInboxKey } from "./core/agent-keys.ts";
import { z } from "zod";
import { env } from "cloudflare:workers";
import { instrument, observe, setProvider } from "@flue/runtime";
import { createCloudflareTracing } from "@flue/runtime/cloudflare";
import { chatProvider } from "./agents/chat-provider.ts";
import type { UserPlanner } from "./user-planner.ts";
import { sideConversation } from "./agents/chat-identity.ts";
import { createAgentRouter } from "@flue/runtime/routing";
import { plannerApi } from "./routes/planner-api.ts";
import { plannerSession, workosAuth, useLocalPlanner, type SessionVariables } from "./access.ts";
import { signIn } from "./routes/sign-in.ts";
import { appEnvironment } from "./environment.ts";
import { Copilot } from "./agents/copilot.ts";
import { chatScope } from "./interfaces/agents-workspace.ts";
import { chatId } from "./routes/chats.ts";
import { plannerOperations, publicOperations, openApiDocument } from "./routes/contract.ts";

// Flue recognizes an existing installation by the tracing object's identity.
const tracing = import.meta.hot?.data.tracing ?? createCloudflareTracing({ content: false });
if (import.meta.hot) import.meta.hot.data.tracing = tracing;
instrument(tracing);
if (env.AI) setProvider(chatProvider(env.AI));
const stopUsageObserver = observe((event) => {
  if (event.type !== "turn" || !event.response.usage) return;
  const { input, cacheRead, cacheWrite, output } = event.response.usage;
  console.info({
    event: "agent_inference_usage",
    environment: appEnvironment(env.APP_ENV),
    agent: event.agentName,
    submissionId: event.submissionId,
    model: event.request.requestedModel,
    purpose: event.purpose,
    uncachedInputTokens: input,
    cachedInputTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    outputTokens: output,
  });
});
if (import.meta.hot) import.meta.hot.dispose(stopUsageObserver);

type PlannerBindings = Omit<Env, "USER_PLANNER"> & {
  USER_PLANNER: DurableObjectNamespace<UserPlanner>;
};
const app = plannerApi<{ Bindings: PlannerBindings; Variables: SessionVariables }>();
app.use(async (c, next) => {
  await next();
  if (c.res.status === 101) return;
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  if (!c.res.headers.has("Referrer-Policy"))
    c.header("Referrer-Policy", "no-referrer");
  if (!c.res.headers.has("Content-Security-Policy"))
    c.header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
});
app.route("/", signIn);
app.use("/api/*", async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && !useLocalPlanner(c.req.raw, c.env)) {
    const origin = c.req.header("Origin");
    const kit = workosAuth(c.env);
    if (!origin || !kit || origin !== new URL(kit.config.redirectUri).origin)
      return c.json({ error: "Invalid request origin." }, 403);
  }
  const headers = new Headers();
  const session = await plannerSession(c.req.raw, c.env, headers);
  if (session instanceof Response) return session;
  c.set("session", session);
  await next();
  for (const value of headers.getSetCookie()) c.header("Set-Cookie", value, { append: true });
});
app.route("/", connectors);
app.route("/", sharedDayGateway);
app.openapi(publicOperations.health, (c) => c.json({ status: "ok" } as const, 200));
app.all(publicOperations.health.path, (c) => {
  c.header("Allow", "GET");
  return c.json({ error: "Method not allowed" }, 405);
});
app.openapi(publicOperations.openapi, (c) => c.json(openApiDocument(), 200));

async function dispatch(request: Request, env: PlannerBindings, identity: string) {
  const clean = new Request(request);
  for (const name of Array.from(clean.headers.keys())) {
    if (name.startsWith("x-2do-agent-")) clean.headers.delete(name);
  }
  clean.headers.set("x-2do-agent-owner", encodeURIComponent(identity));
  return env.USER_PLANNER.getByName(identity).fetch(clean);
}
for (const operation of Object.values(plannerOperations)) {
  app.on(operation.method, operation.getRoutingPath(), async (c) => {
    const response = await dispatch(c.req.raw, c.env, c.get("session").identity);
    return legacyNotebook(c.req.raw) ? legacyResponse(operation.operationId, response) : response;
  });
}

const copilot = createAgentRouter(Copilot);
// Only internal dispatch can mint agent signals. The public composer uploads
// attachments to the owner-scoped image endpoint and sends their references.
const publicTurn = z.strictObject({
  kind: z.literal("user"),
  body: z.string().max(64_000),
  attachments: z.array(z.strictObject({
    type: z.enum(["image", "document"]),
    data: z.string().max(65_536),
    mimeType: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain"]),
    filename: z.string().max(255).optional(),
  })).max(4).optional(),
  idempotencyKey: z.string().min(1).max(256).optional(),
  uid: z.string().max(128).nullable().optional(),
});
app.openapi(publicOperations.deviceReceipt, async (c) => {
  const { identity } = c.get("session");
  const owner = c.env.USER_PLANNER.idFromName(identity).toString();
  if (c.req.header("X-Planner-Scope") !== owner)
    return c.json({ error: "Planner account changed." }, 412);
  const { chat } = c.req.valid("param"),
    value = c.req.valid("json");
  if (chat !== "me" && !(await c.env.USER_PLANNER.getByName(identity).hasSideChat(chat)))
    return c.json({ error: "Conversation missing." }, 404);
  const conversation = chat === "me" ? identity : sideConversation(identity, chat);
  const target = new URL("/" + encodeURIComponent(conversation), c.req.url);
  target.searchParams.set("view", "history");
  target.searchParams.set("limit", "200");
  const registered=await c.env.USER_PLANNER.getByName(identity).recordedDevicePreview(chat,value.submissionId,value.toolCallId);
  let foundCall = registered;
  for (let pages = 0; !foundCall && pages < 25; pages++) {
    const response = await copilot.fetch(new Request(target), c.env, c.executionCtx);
    if (!response.ok) return c.json({ error: "Conversation unavailable." }, 404);
    const page = await response.json<{
      messages: FlueConversationMessage[];
      before?: string | null;
    }>();
    if (hasWorkspaceCall(page.messages, value)) {
      foundCall = true;
      break;
    }
    if (!page.before || page.before === target.searchParams.get("before")) break;
    target.searchParams.set("before", page.before);
  }
  if (!foundCall) return c.json({ error: "Workspace call unavailable." }, 409);
  const preview=await c.env.USER_PLANNER.getByName(identity).receiveDevicePreview(identity,chat,value);
  if(!preview.ok){const body=await preview.json<{error:string}>();return preview.status===403?c.json(body,403):c.json(body,409);}
  if(value.status==="preview"||value.status==="authorize")return c.json(await preview.json<{accepted:true;itemId?:string}>(),202);
  const result = await c.env.USER_PLANNER.getByName(identity).admitWorkspaceTurn(identity,chat,{
    idempotencyKey: "device:" + (await stableInboxKey([value.submissionId, value.toolCallId])),
    message: {
      kind: "signal",
      type: "device_result",
      body: value.label,
      attributes: { status: value.status, toolCallId: value.toolCallId },
    },
  });
  if(!result.ok) throw new Error("Device receipt admission failed.");
  return c.json({ accepted: true as const }, 202);
});
const mount = "/api/agents/copilot";
app.use(mount + "/*", bodyLimit({ maxSize: 128 * 1024, onError: (c) => c.json({ error: "Message too large." }, 413) }));
app.all(mount + "/*", async (c) => {
  const { identity } = c.get("session");
  const url = new URL(c.req.url);
  const [chat, ...rest] = url.pathname.slice(mount.length + 1).split("/");
  let conversation = identity;
  if (chat !== "me" && chat !== encodeURIComponent(identity)) {
    if (
      !chatId.safeParse(chat).success ||
      !(await c.env.USER_PLANNER.getByName(identity).hasSideChat(chat))
    )
      return c.json({ error: "Not found" }, 404);
    conversation = sideConversation(identity, chat);
  }
  const publicUrl = url.href;
  url.pathname = ["/" + encodeURIComponent(conversation), ...rest].join("/");
  let incoming = new Request(url, c.req.raw);
  const resource = rest.join("/");
  if (incoming.method === "POST" && resource && resource !== "abort")
    return c.json({ error: "Unknown chat operation." }, 404);
  if (incoming.method === "POST" && resource === "") {
    const contentType = incoming.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (contentType !== "application/json") return c.json({ error: "Expected application/json." }, 415);
    const result = publicTurn.safeParse(await incoming.json().catch(() => null));
    if (!result.success) return c.json({ error: "Expected a user message." }, 400);
    const message = result.data;
    const key = message.idempotencyKey ?? crypto.randomUUID();
    let scope;
    try { scope=chatScope.parse(JSON.parse(incoming.headers.get("x-2do-context-scope") ?? "[]")); }
    catch { return c.json({error:"Invalid conversation references."},400); }
    const expected=incoming.headers.get("X-Planner-Scope");
    if(expected && expected!==c.env.USER_PLANNER.idFromName(identity).toString())return c.json({error:"Planner changed."},412);
    const {uid,attachments}=message;
    const claim=incoming.headers.get("x-2do-device-claim");
    if(claim && !z.uuid().safeParse(claim).success)return c.json({error:"Invalid originating tab."},400);
    const receipt=await c.env.USER_PLANNER.getByName(identity).admitWorkspaceTurn(identity,chat==="me"||conversation===identity?"me":chat,{
      idempotencyKey:key, ...(uid!==undefined&&{uid}),message:{kind:"user",body:message.body,...(attachments&&{attachments})}
    },scope,claim??undefined);
    if(!receipt.ok)return receipt;
    return Response.json({...await receipt.json<object>(),streamUrl:publicUrl,offset:"-1"},{status:202,headers:{Location:publicUrl}});
  }
  const response = await copilot.fetch(incoming, c.env, c.executionCtx);
  // Flue generates the admission URL from its internal mount-relative request.
  if (response.status === 202 && response.headers.has("Location")) {
    const receipt = await response.json<{ streamUrl: string }>();
    const headers = new Headers(response.headers);
    headers.set("Location", publicUrl);
    return Response.json({ ...receipt, streamUrl: publicUrl }, { status: 202, headers });
  }
  return response;
});

export default app;
