import {
  AuthService, CookieSessionStorage, sessionEncryption,
  type AuthKitConfig, type HeadersBag,
} from "@workos/authkit-session";
import { WorkOS } from "@workos-inc/node";
import { parse } from "hono/utils/cookie";
import { appEnvironment } from "./environment.ts";

export type AuthBindings = {
  APP_ENV?: string;
  PLANNER_HOSTNAME?: string;
  WORKOS_CLIENT_ID?: string;
  WORKOS_API_KEY?: string;
  WORKOS_COOKIE_PASSWORD?: string;
  WORKOS_REDIRECT_URI?: string;
  WORKOS_ISSUER?: string;
};
export type PlannerSession = { identity: string; expires: number | null };
export type SessionVariables = { session: PlannerSession };

const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"];

export function isLocalDevelopmentRequest(request: Request, env: AuthBindings) {
  return appEnvironment(env.APP_ENV) === "development" && loopbackHosts.includes(new URL(request.url).hostname);
}

export function useLocalPlanner(request: Request, env: AuthBindings) {
  return isLocalDevelopmentRequest(request, env) && !env.WORKOS_CLIENT_ID;
}

export const sessionCookie = "wos-session";

class WorkerCookies extends CookieSessionStorage<Request, Response> {
  async getCookie(request: Request, name: string) {
    return parse(request.headers.get("Cookie") ?? "", name)[name] ?? null;
  }
}

function callbackUrl(env: AuthBindings) {
  if (env.PLANNER_HOSTNAME) return "https://" + env.PLANNER_HOSTNAME + "/auth/callback";
  if (appEnvironment(env.APP_ENV) === "development" && env.WORKOS_REDIRECT_URI) {
    const url = new URL(env.WORKOS_REDIRECT_URI);
    if (loopbackHosts.includes(url.hostname) && url.pathname === "/auth/callback") return url.href;
  }
}

let cached: { config: AuthKitConfig; service: AuthService<Request, Response> } | undefined;

export function workosAuth(env: AuthBindings) {
  const clientId = env.WORKOS_CLIENT_ID;
  const cookiePassword = env.WORKOS_COOKIE_PASSWORD;
  const redirectUri = callbackUrl(env);
  if (!clientId || !cookiePassword || cookiePassword.length < 32 || !redirectUri) return;
  const issuer = env.WORKOS_ISSUER || "https://api.workos.com/user_management/" + clientId;
  if (!cached || cached.config.clientId !== clientId || cached.config.apiKey !== env.WORKOS_API_KEY ||
      cached.config.redirectUri !== redirectUri || cached.config.cookiePassword !== cookiePassword ||
      cached.config.issuer !== issuer) {
    const config: AuthKitConfig = {
      clientId, apiKey: env.WORKOS_API_KEY, cookiePassword, redirectUri, issuer,
      cookieName: sessionCookie, cookieMaxAge: 60 * 60 * 24 * 30, cookieSameSite: "lax", apiHttps: true,
    };
    const client = new WorkOS({ clientId, apiKey: env.WORKOS_API_KEY });
    cached = { config, service: new AuthService(config, new WorkerCookies(config), client, sessionEncryption) };
  }
  return cached;
}

export function appendCookies(target: Headers, bag?: HeadersBag) {
  for (const [key, values] of Object.entries(bag ?? {})) {
    if (key.toLowerCase() === "set-cookie") {
      for (const value of Array.isArray(values) ? values : [values]) target.append("Set-Cookie", value);
    }
  }
}

export async function plannerSession(request: Request, env: AuthBindings, headers: Headers): Promise<PlannerSession | Response> {
  if (useLocalPlanner(request, env)) return { identity: "dev:local", expires: null };
  const kit = workosAuth(env);
  if (!kit) return Response.json({ error: "WorkOS sign-in is not configured." }, { status: 503 });
  const { auth, refreshedSessionData } = await kit.service.withAuth(request);
  const claims = auth.user && auth.claims;
  if (!auth.user || !claims || claims.sub !== auth.user.id || claims.client_id !== kit.config.clientId ||
      claims.iss !== kit.config.issuer || typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) {
    return Response.json({ error: "Sign in to your planner." }, { status: 401 });
  }
  if (refreshedSessionData) appendCookies(headers, (await kit.service.saveSession(undefined, refreshedSessionData)).headers);
  return { identity: "workos:" + auth.user.id, expires: claims.exp * 1000 };
}
