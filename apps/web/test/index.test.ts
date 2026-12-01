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
