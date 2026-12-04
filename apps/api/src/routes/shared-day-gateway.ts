import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { isLocalDevelopmentRequest, type AuthBindings, type SessionVariables } from "../access.ts";
import type { GoogleSecrets } from "../connectors/auth.ts";
import { verifySharedInvite } from "../core/shared-days.ts";
import type { UserPlanner } from "../user-planner.ts";

type SharedDayBindings = AuthBindings &
  Pick<GoogleSecrets, "PLANNER_HOSTNAME" | "GOOGLE_CONNECTOR_ORIGIN" | "GOOGLE_TOKEN_KEY"> & {
    USER_PLANNER: DurableObjectNamespace<UserPlanner>;
  };

export const sharedDayGateway = new Hono<{ Bindings: SharedDayBindings; Variables: SessionVariables }>();
sharedDayGateway.use("/api/shared-days/*", bodyLimit({ maxSize: 4096 }));
sharedDayGateway.all("/api/shared-days/:owner/:day/:action", async (c) => {
  const session = c.get("session");
  const { owner, day, action } = c.req.param();
  const namespace = c.env.USER_PLANNER;
  const viewerId = namespace.idFromName(session.identity);
  const viewer = viewerId.toString();
  if (!z.iso.date().safeParse(day).success || (owner !== "me" && !/^[a-f0-9]{64}$/.test(owner)))
    return c.json({ error: "Unknown page" }, 404);
  const origin = c.req.header("Origin");
  if (c.req.method !== "GET" || action === "socket") {
    const allowed = c.env.PLANNER_HOSTNAME
      ? "https://" + c.env.PLANNER_HOSTNAME
      : c.env.GOOGLE_CONNECTOR_ORIGIN || new URL(c.req.url).origin;
    const localOrigin =
      isLocalDevelopmentRequest(c.req.raw, c.env) &&
      origin &&
      /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
    if (!origin || (origin !== allowed && !localOrigin))
      return c.json({ error: "Invalid page origin" }, 403);
  }
  const expected = c.req.header("X-Planner-Scope") ?? c.req.query("viewer");
  if (expected && expected !== viewer) return c.json({ error: "Account changed" }, 412);
  let id;
  try {
    id = owner === "me" ? viewerId : namespace.idFromString(owner);
  } catch {
    return c.json({ error: "Unknown page" }, 404);
  }
  const crossTenant = owner !== "me" && owner !== viewer;
  let forwardRaw = c.req.raw;
  if (crossTenant) {
    if (action === "open" || action === "invite") {
      return c.json({ error: "Only the page owner can change sharing settings." }, 403);
    }
    if (action === "join") {
      const inviteSecret = c.env.WORKOS_COOKIE_PASSWORD ?? c.env.GOOGLE_TOKEN_KEY;
      if (inviteSecret) {
        const text = await c.req.raw.text();
        let token: unknown;
        try {
          token = (JSON.parse(text) as { token?: unknown } | null)?.token;
        } catch {
          return c.json({ error: "Invitation expired or invalid." }, 403);
        }
        if (typeof token !== "string" || !verifySharedInvite(inviteSecret, owner, day, token))
          return c.json({ error: "Invitation expired or invalid." }, 403);
        forwardRaw = new Request(c.req.raw.url, {
          method: c.req.raw.method,
          headers: c.req.raw.headers,
          body: text,
        });
      }
    } else if (!(await namespace.get(viewerId).hasJoinedSharedDay(owner, day))) {
      return c.json({ error: "This day has not been shared with you." }, 403);
    }
  }
  const request = new Request(forwardRaw);
  request.headers.set("X-2do-Room-Viewer", viewer);
  request.headers.set("X-2do-Room-Expires", String(session.expires ?? 0));
  const response = await namespace.get(id).fetch(request);
  if (crossTenant) {
    if (action === "join" && response.ok) {
      await namespace.get(viewerId).rememberJoinedSharedDay(owner, day);
    } else if (action !== "join" && response.status === 403) {
      await namespace.get(viewerId).forgetJoinedSharedDay(owner, day);
    }
  }
  return response;
});
