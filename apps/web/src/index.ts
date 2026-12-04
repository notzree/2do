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

const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "worker-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

function withSecurityHeaders(response: Response, includeCsp: boolean) {
  if (response.status === 101) return response;
  const secured = new Response(response.body, response);
  secured.headers.set("X-Content-Type-Options", "nosniff");
  secured.headers.set("X-Frame-Options", "DENY");
  if (!secured.headers.has("Referrer-Policy"))
    secured.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  secured.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (includeCsp && !secured.headers.has("Content-Security-Policy"))
    secured.headers.set("Content-Security-Policy", contentSecurityPolicy);
  return secured;
}

export default {
  async fetch(request: Request, env: RoutingBindings) {
    const { pathname } = new URL(request.url);
    const enforceCsp = !env.API_DEV_URL;
    if (pathname === "/app" || pathname.startsWith("/app/")) {
      const gate = await apiRequest(request, env);
      if (gate.status !== 204) return withSecurityHeaders(gate, false);
      const asset = await env.ASSETS.fetch(request);
      const response = withSecurityHeaders(asset, enforceCsp);
      response.headers.set("Cache-Control", "private, no-store");
      for (const cookie of gate.headers.getSetCookie()) response.headers.append("Set-Cookie", cookie);
      return response;
    }
    if (pathname.startsWith("/auth/") || pathname === "/hooks/gmail" || pathname === "/hooks/google-calendar" ||
        pathname === "/api" || pathname.startsWith("/api/")) return apiRequest(request, env);
    return withSecurityHeaders(await env.ASSETS.fetch(request), enforceCsp);
  },
} satisfies ExportedHandler<Env>;
