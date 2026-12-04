import { Hono } from "hono";
import { useLocalPlanner, workosAuth, appendCookies, plannerSession, type AuthBindings } from "../access.ts";

export const signIn = new Hono<{ Bindings: AuthBindings }>();

function redirect(location: string, headers: Headers) {
  headers.set("Location", location);
  headers.set("Cache-Control", "no-store");
  return new Response(null, { status: 303, headers });
}

function plannerPath(path: string) {
  if (!path.startsWith("/app")) return "/app";
  const url = new URL(path, "https://planner.invalid");
  return url.origin === "https://planner.invalid" && (url.pathname === "/app" || url.pathname.startsWith("/app/"))
    ? url.pathname + url.search : "/app";
}

signIn.get("/auth/:action", async (c) => {
  const action = c.req.param("action");
  if (!["login", "signup", "callback"].includes(action)) return c.notFound();
  const headers = new Headers({ "Referrer-Policy": "no-referrer" });
  if (useLocalPlanner(c.req.raw, c.env)) return redirect("/app", headers);
  const kit = workosAuth(c.env);
  if (!kit) return c.text("WorkOS sign-in is not configured.", 503);
  if (action === "callback") {
    const state = c.req.query("state"), code = c.req.query("code");
    if (code && state) {
      try {
        const result = await kit.service.handleCallback(c.req.raw, new Response(), { code, state });
        appendCookies(headers, result.headers);
        return redirect(plannerPath(result.returnPathname), headers);
      } catch (e) {
        console.warn(
          JSON.stringify({
            event: "authkit_callback_failed",
            name: e instanceof Error ? e.name : "unknown",
            message: e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300),
          }),
        );
      }
    }
    if (state) appendCookies(headers, (await kit.service.clearPendingVerifier(undefined, { state })).headers);
    headers.set("Content-Type", "text/html; charset=utf-8");
    return new Response('Sign-in did not finish. <a href="/auth/login">Sign in again</a>.', { status: 400, headers });
  }
  const returnPathname = plannerPath(c.req.query("returnTo") || "/app");
  const result = action === "signup"
    ? await kit.service.createSignUp(undefined, { returnPathname })
    : await kit.service.createSignIn(undefined, { returnPathname });
  appendCookies(headers, result.headers);
  return redirect(result.url, headers);
});

signIn.post("/auth/logout", async (c) => {
  const headers = new Headers();
  if (useLocalPlanner(c.req.raw, c.env)) return redirect("/", headers);
  const kit = workosAuth(c.env);
  if (!kit) return c.text("WorkOS sign-in is not configured.", 503);
  const origin = new URL(kit.config.redirectUri).origin;
  if (c.req.header("Origin") !== origin) return c.text("Invalid request origin.", 403);
  const { auth } = await kit.service.withAuth(c.req.raw);
  if (auth.user) {
    const result = await kit.service.signOut(auth.sessionId, { returnTo: origin + "/" });
    appendCookies(headers, result.headers);
    return redirect(result.logoutUrl, headers);
  }
  appendCookies(headers, (await kit.service.clearSession(new Response())).headers);
  return redirect("/", headers);
});

// The public web Worker serves the SPA only after this check succeeds.
signIn.get("/app/*", async (c) => {
  const headers = new Headers();
  const session = await plannerSession(c.req.raw, c.env, headers);
  if (session instanceof Response) {
    if (session.status !== 401) return session;
    const url = new URL(c.req.url);
    return redirect("/auth/login?returnTo=" + encodeURIComponent(url.pathname + url.search), headers);
  }
  return new Response(null, { status: 204, headers });
});
