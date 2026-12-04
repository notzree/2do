import { HTTPException } from "hono/http-exception";
import { errors } from "jose";
import { z } from "zod";
import { useLocalPlanner, type AuthBindings, type SessionVariables } from "../access.ts";
import { verifyWatchToken } from "./calendar-watches.ts";
import { connectorOrigin, gmailAgentConnectionName, verifiedGoogleIdentity } from "./auth.ts";
import type { ConnectorEnv } from "./connection.ts";
import { plannerApi } from "../routes/planner-api.ts";
import { connectionOperations as ops, connectionGuideResult } from "../routes/connections.ts";
import { plannerScopeHeader } from "../interfaces/notebook.ts";
import { healthOptions, mailCapabilities, type ConnectorKind } from "../interfaces/connectors.ts";
import { bodyLimit } from "hono/body-limit";

type Bindings = ConnectorEnv & AuthBindings;
type Context = { Bindings: Bindings; Variables: SessionVariables & { owner: string; identity: string } };
const notice = z.object({
  subscription: z.string(),
  message: z.object({ data: z.string().max(4096) }),
});
const mailbox = z.object({ emailAddress: z.email(), historyId: z.union([z.string(), z.number()]) });
export const connectors = plannerApi<Context>();
connectors.post("/hooks/gmail", bodyLimit({ maxSize: 16_384 }), async (c) => {
  const { GMAIL_PUSH_SERVICE_ACCOUNT, GMAIL_PUSH_SUBSCRIPTION } = c.env;
  const origin = connectorOrigin(c.env);
  if (!origin || !GMAIL_PUSH_SERVICE_ACCOUNT || !GMAIL_PUSH_SUBSCRIPTION)
    return c.body(null, 503);
  const bearer = c.req.header("Authorization");
  if (!bearer?.startsWith("Bearer ")) return c.body(null, 401);
  try {
    const identity = await verifiedGoogleIdentity(
      bearer.slice(7),
      new URL("/hooks/gmail", origin).href,
    );
    if (identity.email !== GMAIL_PUSH_SERVICE_ACCOUNT.toLowerCase()) return c.body(null, 403);
  } catch (e) {
    if (e instanceof errors.JWKSTimeout || !(e instanceof errors.JOSEError))
      return c.body(null, 503);
    return c.body(null, 401);
  }
  const body = notice.safeParse(await c.req.json().catch(() => null));
  if (!body.success || body.data.subscription !== GMAIL_PUSH_SUBSCRIPTION) return c.body(null, 400);
  let info;
  try {
    info = mailbox.parse(JSON.parse(atob(body.data.message.data)));
  } catch {
    return c.body(null, 400);
  }
  const email = info.emailAddress.toLowerCase();
  const id = await c.env.GMAIL_DIRECTORY.getByName(email).owner();
  if (id) await c.env.GOOGLE_CONNECTION.get(c.env.GOOGLE_CONNECTION.idFromString(id)).wake(email);
  return c.body(null, 204);
});
connectors.post("/hooks/google-calendar", async (c) => {
  const key = c.env.GOOGLE_TOKEN_KEY;
  if (!key) return c.body(null, 503);
  const value = c.req.header("X-Goog-Channel-Token") ?? "";
  const match = /^([a-f0-9]{64})\.([a-f0-9-]{36})\.([a-f0-9]{32})$/.exec(value);
  const channel = c.req.header("X-Goog-Channel-ID");
  const resource = c.req.header("X-Goog-Resource-ID");
  if (!match || !channel || !resource) return c.body(null, 403);
  if (!verifyWatchToken(key, match[1], channel, match[2], match[3])) return c.body(null, 403);
  let id;
  try {
    id = c.env.GOOGLE_CONNECTION.idFromString(match[1]);
  } catch {
    return c.body(null, 403);
  }
  const valid = await c.env.GOOGLE_CONNECTION.get(id).calendarNotice(channel, match[2], resource);
  return c.body(null, valid ? 204 : 403);
});
const guard = async (c: import("hono").Context<Context>, next: import("hono").Next) => {
  const { identity } = c.get("session");
  const owner = c.env.USER_PLANNER.idFromName(identity).toString();
  const expected = c.req.header(plannerScopeHeader);
  if (expected && expected !== owner) return c.json({ error: "Planner account changed." }, 412);
  const origin = c.req.header("Origin");
  if (
    !["GET", "HEAD", "OPTIONS"].includes(c.req.method) &&
    (origin
      ? origin !== (connectorOrigin(c.env) ?? new URL(c.req.url).origin)
      : !useLocalPlanner(c.req.raw, c.env))
  )
    return c.json({ error: "Invalid request origin." }, 403);
  c.set("owner", owner);
  c.set("identity",identity);
  c.header(plannerScopeHeader, owner);
  await next();
};
connectors.use("/api/connections/*", guard);
connectors.use("/api/events/:id/calendar-link", guard);
function connection(c: import("hono").Context<Context>, kind: ConnectorKind) {
  return c.env.GOOGLE_CONNECTION.getByName(kind + "/" + c.get("owner"));
}
function gmailAgent(c: import("hono").Context<Context>) {
  return c.env.GOOGLE_CONNECTION.getByName(gmailAgentConnectionName(c.get("owner")));
}
function planner(c: import("hono").Context<Context>) {
  return c.env.USER_PLANNER.get(c.env.USER_PLANNER.idFromString(c.get("owner")));
}
connectors.openapi(ops.guide,async c=>c.json(connectionGuideResult.parse(await planner(c).startConnectionGuide(crypto.randomUUID(),c.req.valid("json"))),200));
connectors.openapi(ops.status, async (c) => {
  const { kind } = c.req.valid("param");
  const status = await connection(c, kind).status(kind);
  if (kind === "gmail" && status.mailSuggestions) {
    const retry = await planner(c).incomingAnalysisRetry("gmail");
    if (retry) status.mailAnalysisRetry = retry;
  }
  return c.json(status, 200);
});
connectors.openapi(ops.begin, async (c) => {
  const { kind } = c.req.valid("param");
  const body = c.req.valid("json");
  if (kind === "google-calendar" && !("importEvents" in body))
    throw new HTTPException(400, { message: "Choose your calendar sync directions." });
  const options = {
    importEvents: kind === "google-calendar" && "importEvents" in body && body.importEvents === true,
    exportEvents: kind === "google-calendar" && "exportEvents" in body && body.exportEvents === true,
  };
  if(kind==="gmail") await planner(c).rememberConnectorOwner(c.get("identity"));
  const requestedCaps =
    kind === "gmail" && ("draft" in body || "send" in body)
      ? mailCapabilities.safeParse(body).data
      : undefined;
  const result = await connection(c, kind).begin(
    c.get("owner"),
    kind,
    options,
    kind === "google-health" ? healthOptions.safeParse(body).data : undefined,
    false,
    requestedCaps,
  );
  if ("error" in result) throw new HTTPException(result.status, { message: result.error });
  return c.json({ url: result.url }, 200);
});
connectors.openapi(ops.callback, async (c) => {
  const { code, state } = c.req.valid("query");
  if (!code) {
    await connection(c, c.req.valid("param").kind).cancelPending(state);
    return c.text("Google access was declined. Return to 2do Settings to try again.", 400);
  }
  const error = await connection(c, c.req.valid("param").kind).complete(state, code);
  if (error) return c.text(error, 400);
  return c.redirect(
    new URL("/app/settings?section=connections", connectorOrigin(c.env)).href,
    303,
  );
});
connectors.openapi(ops.gmailAgentStatus, async (c) =>
  c.json(await gmailAgent(c).gmailAgentStatus(), 200),
);
connectors.openapi(ops.gmailAgentBegin, async (c) => {
  const result = await gmailAgent(c).beginGmailAgent(c.get("owner"));
  if ("error" in result) throw new HTTPException(result.status, { message: result.error });
  return c.json({ url: result.url }, 200);
});
connectors.openapi(ops.gmailAgentCallback, async (c) => {
  const { code, state } = c.req.valid("query");
  if (!code) {
    await gmailAgent(c).cancelPending(state);
    return c.text("Gmail search access was declined. Return to Agents settings to try again.", 400);
  }
  const error = await gmailAgent(c).complete(state, code, true);
  if (error) return c.text(error, 400);
  return c.redirect(new URL("/app/settings?section=agent#connection-gmail-agent", connectorOrigin(c.env)).href, 303);
});
connectors.openapi(ops.gmailAgentRemove, async (c) => {
  await gmailAgent(c).disconnect();
  return c.body(null, 204);
});
connectors.openapi(ops.healthOptions,async c=>c.json({authorized:await connection(c,"google-health").setHealthOptions(c.req.valid("json"))},200));
connectors.openapi(ops.backfill,async c=>{
  const {from,to}=c.req.valid("json");
  const result=await connection(c,"google-health").backfillWorkouts(from,to);
  if(!result) return c.json({error:"Enable Fitness and workout tracking first."},409);
  return c.json(result,200);
});
connectors.openapi(ops.recovery,async c=>{
  const {from,to}=c.req.valid("query");
  return c.json(await connection(c,"google-health").recoveryDays(from,to),200);
});
connectors.openapi(ops.recentWorkouts, async (c) => c.json(await planner(c).recentWearableWorkouts(), 200));
connectors.openapi(ops.mailFilter, async c => {
  const { filter } = c.req.valid("json");
  if (!(await connection(c, "gmail").setMailFilter(filter))) return c.json({error:"Connect Gmail first."}, 409);
  return c.json({filter}, 200);
});
connectors.openapi(ops.mailFilterConfig, async (c) => {
  const config = c.req.valid("json");
  if (!(await connection(c, "gmail").setMailFilterConfig(config)))
    return c.json({ error: "Connect Gmail first." }, 409);
  return c.json(config, 200);
});
connectors.openapi(ops.gmailLabels, async (c) => {
  const labels = await connection(c, "gmail").listGmailLabels(c.req.valid("query").refresh === "true");
  if (!labels) return c.json({ error: "Connect Gmail first." }, 409);
  return c.json(labels, 200);
});
connectors.openapi(ops.mailSuggestions, async (c) => {
  const {enabled} = c.req.valid("json");
  if(enabled) await planner(c).rememberConnectorOwner(c.get("identity"));
  if (!(await connection(c, "gmail").setMailSuggestions(enabled)))
    return c.json({error:"Connect Gmail first."}, 409);
  return c.json({enabled}, 200);
});
connectors.openapi(ops.mailCapabilities, async (c) =>
  c.json(await connection(c, "gmail").setMailCapabilities(c.req.valid("json")), 200),
);
connectors.openapi(ops.proposeEmailDraft, async (c) =>
  c.json({ error: "Draft proposals are created through Copilot or email triage." }, 409),
);
connectors.openapi(ops.proposeEmailReply, async (c) =>
  c.json({ error: "Reply proposals are created through Copilot or email triage." }, 409),
);
connectors.openapi(ops.options, async (c) =>
  c.json({ authorized: await connection(c, "google-calendar").options(c.req.valid("json")) }, 200),
);
connectors.openapi(ops.remove, async (c) => {
  await connection(c, c.req.valid("param").kind).disconnect();
  return c.body(null, 204);
});
connectors.openapi(ops.readLink, async (c) =>
  c.json({ status: await planner(c).calendarLinkStatus(c.req.valid("param").id) }, 200),
);
connectors.openapi(ops.link, async (c) => {
  const id = c.req.valid("param").id;
  if (!(await connection(c, "google-calendar").link(id, c.req.valid("json").enabled)))
    return c.json({ error: "Enable calendar export in Connections first." }, 409);
  return c.json({ status: await planner(c).calendarLinkStatus(id) }, 200);
});

connectors.openapi(ops.deleteEvent, async (c) => {
  const ok = await connection(c, "google-calendar").deleteEvent(
    c.req.valid("param").id,
    c.req.valid("query").revision,
  );
  if (!ok)
    return c.json(
      { error: "Refresh the published event and enable export before deleting both copies." },
      409,
    );
  return c.json({ queued: true as const }, 202);
});
