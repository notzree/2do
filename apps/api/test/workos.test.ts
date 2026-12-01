import { env } from "cloudflare:test";
import { expect, it, vi } from "vite-plus/test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import app from "../src/app.ts";

const origin = "https://planner.example";
const clientId = "client_test";
const settings = {
  ...env, PLANNER_HOSTNAME: "planner.example", WORKOS_CLIENT_ID: clientId,
  WORKOS_COOKIE_PASSWORD: "test-cookie-password-for-authkit-integration",
};
const request = (path: string, init?: RequestInit, config = settings) =>
  app.request(origin + path, init, config as unknown as Env);

it("requires WorkOS for planner pages, agents, and the API", async () => {
  const anonymous = (path: string, init?: RequestInit) => request(path, init, { ...settings, WORKOS_COOKIE_PASSWORD: "separate-anonymous-test-encryption-key" });
  for (const path of ["/app", "/app/shared/example?day=today"]) {
    const result = await anonymous(path);
    expect(result.status).toBe(303);
    expect(result.headers.get("Location")).toBe("/auth/login?returnTo=" + encodeURIComponent(path));
  }
  for (const path of ["/api", "/api/tasks", "/api/agents/copilot/me", "/api/health", "/api/connections/gmail"]) {
    expect((await anonymous(path, { headers: { "Cf-Access-Jwt-Assertion": "obsolete" } })).status).toBe(401);
  }
  expect((await anonymous("/auth/callback?code=unused&state=mismatched")).status).toBe(400);
  expect((await anonymous("/auth/logout", { method: "POST", headers: { Origin: "https://elsewhere.example" } })).status).toBe(403);
});

it("exchanges a browser-bound code, isolates users, rotates expired sessions and signs out", async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...await exportJWK(publicKey), kid: "workos-test", alg: "RS256" };
  let id = "user_alice", expire = false, refreshes = 0;
  const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input, init);
    if (new URL(req.url).pathname === "/sso/jwks/" + clientId) return Response.json({ keys: [jwk] });
    expect(new URL(req.url).pathname).toBe("/user_management/authenticate");
    const body = await req.json<{ grant_type: string; code_verifier?: string }>();
    if (body.grant_type === "refresh_token") refreshes++;
    else expect(body.code_verifier).toBeTruthy();
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ client_id: clientId, sid: "session_test", auth_time: now })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid }).setSubject(id)
      .setIssuer("https://api.workos.com/user_management/" + clientId)
      .setIssuedAt(now).setExpirationTime(expire ? now - 10 : now + 300).sign(privateKey);
    return Response.json({ user: { id, email_verified: true, created_at: new Date(), updated_at: new Date() },
      access_token: token, refresh_token: "refresh_token", authentication_method: "Password" });
  });
  async function login() {
    const login = await request("/auth/login?returnTo=%2Fapp%2Fweek%3Fdate%3D2026-11-30");
    const url = new URL(login.headers.get("Location")!);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(origin + "/auth/callback");
    const pkce = login.headers.getSetCookie()[0].split(";")[0];
    const callback = await request("/auth/callback?code=test&state=" + encodeURIComponent(url.searchParams.get("state")!), { headers: { Cookie: pkce } });
    expect(callback.status, "Provider requests: " + upstream.mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : String(input)).pathname).join(", ")).toBe(303);
    expect(callback.headers.get("Location")).toBe("/app/week?date=2026-11-30");
    const cookies = callback.headers.getSetCookie();
    expect(cookies).toHaveLength(2);
    const session = cookies.find(value => value.startsWith("wos-session="))!;
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/Secure/i);
    return session.split(";")[0];
  }
  try {
    const alice = await login();
    const tasks = (cookie: string) => request("/api/tasks", { headers: { Cookie: cookie } });
    const first = await tasks(alice);
    expect(first.status).toBe(200);
    expect(first.headers.get("X-Planner-Scope")).toBe(env.USER_PLANNER.idFromName("workos:user_alice").toString());
    expect((await tasks(await login())).headers.get("X-Planner-Scope")).toBe(first.headers.get("X-Planner-Scope"));
    id = "user_bob";
    expire = true;
    const bob = await login();
    expire = false;
    const second = await tasks(bob);
    expect(second.headers.get("X-Planner-Scope")).toBe(env.USER_PLANNER.idFromName("workos:user_bob").toString());
    expect(refreshes).toBe(1);
    expect(second.headers.getSetCookie()[0]).toMatch(/^wos-session=/);
    const logout = await request("/auth/logout", { method: "POST", headers: { Cookie: alice, Origin: origin } });
    expect(logout.status).toBe(303);
    expect(new URL(logout.headers.get("Location")!).pathname).toContain("/sessions/logout");
    expect(logout.headers.getSetCookie()[0]).toContain("wos-session=");
  } finally { upstream.mockRestore(); }
});
