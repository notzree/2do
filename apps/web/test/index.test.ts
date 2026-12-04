import { expect, it, vi } from "vite-plus/test";
import worker from "../src/index.ts";

it.each([
	["/api", "API"],
	["/api/health", "API"],
	["/hooks/gmail", "API"],
	["/hooks/google-calendar", "API"],
	["/hooks/gmail/other", "ASSETS"],
	["/apiary", "ASSETS"],
] as const)("routes %s to %s", async (path, target) => {
	const env = {
		API: { fetch: vi.fn(async () => new Response("API")) },
		API_DEV_URL: "",
		ASSETS: { fetch: vi.fn(async () => new Response("ASSETS")) },
	};
	const request = new Request(new URL(path, "https://example.com"));
	const response = await worker.fetch(request, env);
	expect(await response.text()).toBe(target);
	expect(env[target].fetch).toHaveBeenCalledWith(request);
});

it("serves the private app shell only after the API validates the session", async () => {
  const request = new Request("https://twodo.example/app/week");
  const assets = vi.fn(async () => new Response("planner"));
  const api = vi.fn(async () => new Response(null, { status: 303, headers: { Location: "/auth/login" } }));
  const env = { API: { fetch: api }, API_DEV_URL: "", ASSETS: { fetch: assets } };
  expect((await worker.fetch(request, env)).status).toBe(303);
  expect(assets).not.toHaveBeenCalled();
  api.mockResolvedValue(new Response(null, { status: 204, headers: { "Set-Cookie": "wos-session=rotated" } }));
  const shell = await worker.fetch(request, env);
  expect(await shell.text()).toBe("planner");
  expect(shell.headers.get("Cache-Control")).toContain("no-store");
  expect(shell.headers.get("Set-Cookie")).toBe("wos-session=rotated");
});

it("applies security headers and strict CSP on web asset responses while skipping CSP in dev and preserving 101 upgrades (M4)", async () => {
  const assets = vi.fn(async () => new Response("<html></html>", { headers: { "Content-Type": "text/html" } }));
  const api = vi.fn(async () => new Response(null, { status: 204 }));
  const env = { API: { fetch: api }, API_DEV_URL: "", ASSETS: { fetch: assets } };

  for (const url of ["https://twodo.example/", "https://twodo.example/app/week"]) {
    const res = await worker.fetch(new Request(url), env);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(res.headers.get("Permissions-Policy")).toContain("camera=()");
    expect(res.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  }

  // Dev mode omits CSP so Vite HMR inline scripts continue working, while keeping framing/MIME guards.
  const devRes = await worker.fetch(new Request("https://twodo.example/"), {
    API: { fetch: api },
    API_DEV_URL: "http://localhost:8787",
    ASSETS: { fetch: assets },
  });
  expect(devRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(devRes.headers.get("X-Frame-Options")).toBe("DENY");
  expect(devRes.headers.get("Content-Security-Policy")).toBeNull();

  // 101 WebSocket upgrade responses pass through without cloning.
  const upgrade = { status: 101, headers: new Headers() } as unknown as Response;
  const wsRes = await worker.fetch(new Request("https://twodo.example/ws"), {
    API: { fetch: api },
    API_DEV_URL: "",
    ASSETS: { fetch: vi.fn(async () => upgrade) },
  });
  expect(wsRes).toBe(upgrade);
});

it("handles null push payloads, mismatched scopes (userVisibleOnly fallback), and malformed notificationclick URLs in agent-worker.js (L13)", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const source = readFileSync(resolve(import.meta.dirname, "../public/agent-worker.js"), "utf8");
  const listeners = new Map<string, (event: unknown) => void>();
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  let cachedScope: string | null = "scope-a";
  const swSelf = {
    location: { origin: "https://twodo.example" },
    addEventListener(type: string, fn: (event: unknown) => void) {
      listeners.set(type, fn);
    },
    registration: {
      async showNotification(title: string, options: Record<string, unknown>) {
        shown.push({ title, options });
      },
    },
    clients: {
      async openWindow(href: string) {
        opened.push(href);
      },
    },
  };
  const swCaches = {
    async open() {
      return {
        async match() {
          return cachedScope === null ? undefined : new Response(cachedScope);
        },
      };
    },
  };
  new Function("self", "caches", source)(swSelf, swCaches);

  const firePush = async (data: { json: () => unknown } | null) => {
    const waits: Promise<unknown>[] = [];
    listeners.get("push")!({ data, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };

  // null JSON payload and mismatched scope must not throw and must still satisfy userVisibleOnly.
  await firePush({ json: () => null });
  await firePush({ json: () => ({ id: "n1", scope: "other-scope", title: "Secret" }) });
  expect(shown).toHaveLength(2);
  expect(shown.every((n) => n.title === "2do" && n.options.tag === "2do-update")).toBe(true);

  // Valid matching scope shows the real notice.
  await firePush({ json: () => ({ id: "n2", scope: "scope-a", title: "Standup", body: "In 10m" }) });
  expect(shown[2]).toMatchObject({ title: "Standup", options: { body: "In 10m", tag: "n2" } });

  // Malformed data.url in notificationclick falls back safely to /app instead of throwing.
  const clickWaits: Promise<unknown>[] = [];
  listeners.get("notificationclick")!({
    notification: { close: vi.fn(), data: { url: "http://[::1" } },
    waitUntil: (p: Promise<unknown>) => clickWaits.push(p),
  });
  await Promise.all(clickWaits);
  expect(opened).toEqual(["https://twodo.example/app"]);

  // Cross-origin URL is still rejected.
  const evilWaits: Promise<unknown>[] = [];
  listeners.get("notificationclick")!({
    notification: { close: vi.fn(), data: { url: "https://evil.example/app" } },
    waitUntil: (p: Promise<unknown>) => evilWaits.push(p),
  });
  await Promise.all(evilWaits);
  expect(opened).toEqual(["https://twodo.example/app"]);
});
