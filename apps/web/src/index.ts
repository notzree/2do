type RoutingBindings = {
  API: Pick<Env["API"], "fetch">;
  API_DEV_URL: string;
  ASSETS: Pick<Env["ASSETS"], "fetch">;
};

function apiRequest(request: Request, env: RoutingBindings) {
  if (!env.API_DEV_URL) return env.API.fetch(request);
  const url = new URL(request.url);
  const dev = new URL(env.API_DEV_URL);
  url.protocol = dev.protocol;
  url.host = dev.host;
  return fetch(new Request(url, request), { redirect: "manual" });
}

export default {
  async fetch(request: Request, env: RoutingBindings) {
    const { pathname } = new URL(request.url);
    if (pathname === "/app" || pathname.startsWith("/app/")) {
      const gate = await apiRequest(request, env);
      if (gate.status !== 204) return gate;
      const asset = await env.ASSETS.fetch(request);
      const response = new Response(asset.body, asset);
      response.headers.set("Cache-Control", "private, no-store");
      for (const cookie of gate.headers.getSetCookie()) response.headers.append("Set-Cookie", cookie);
      return response;
    }
    if (pathname.startsWith("/auth/") || pathname === "/hooks/gmail" || pathname === "/hooks/google-calendar" ||
        pathname === "/api" || pathname.startsWith("/api/")) return apiRequest(request, env);
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
