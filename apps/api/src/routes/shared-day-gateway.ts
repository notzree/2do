import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { identifySession, isLocalPlannerEnabled, type AccessConfig } from "../access.ts";
import type { GoogleSecrets } from "../connectors/auth.ts";
import type { UserPlanner } from "../user-planner.ts";

type SharedDayBindings = AccessConfig &
  Pick<GoogleSecrets, "PLANNER_HOSTNAME" | "GOOGLE_CONNECTOR_ORIGIN"> & {
    USER_PLANNER: DurableObjectNamespace<UserPlanner>;
  };

export const sharedDayGateway = new Hono<{ Bindings: SharedDayBindings }>();
sharedDayGateway.use("/api/shared-days/*", bodyLimit({ maxSize: 4096 }));
sharedDayGateway.all("/api/shared-days/:owner/:day/:action", async (c) => {
  const session = await identifySession(c.req.raw, c.env);
  if (session instanceof Response) return session;
  const { owner, day, action } = c.req.param();
  const namespace = c.env.USER_PLANNER;
  const viewer = namespace.idFromName(session.identity).toString();
  if (!z.iso.date().safeParse(day).success || (owner !== "me" && !/^[a-f0-9]{64}$/.test(owner)))
    return c.json({ error: "Unknown page" }, 404);
  const origin = c.req.header("Origin");
  if (c.req.method !== "GET" || action === "socket") {
    const allowed = c.env.PLANNER_HOSTNAME
      ? "https://" + c.env.PLANNER_HOSTNAME
      : c.env.GOOGLE_CONNECTOR_ORIGIN || new URL(c.req.url).origin;
    const localOrigin =
      isLocalPlannerEnabled(c.env) &&
      origin &&
      /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin) &&
      ["localhost", "127.0.0.1", "[::1]"].includes(new URL(c.req.url).hostname);
    if (!origin || (origin !== allowed && !localOrigin))
      return c.json({ error: "Invalid page origin" }, 403);
  }
  const expected = c.req.header("X-Planner-Scope") ?? c.req.query("viewer");
  if (expected && expected !== viewer) return c.json({ error: "Account changed" }, 412);
  let id;
  try {
    id = owner === "me" ? namespace.idFromName(session.identity) : namespace.idFromString(owner);
  } catch {
    return c.json({ error: "Unknown page" }, 404);
  }
  const request = new Request(c.req.raw);
  request.headers.set("X-2do-Room-Viewer", viewer);
  request.headers.set("X-2do-Room-Expires", String(session.expires ?? 0));
  return namespace.get(id).fetch(request);
});
