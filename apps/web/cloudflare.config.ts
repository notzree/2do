import { argv, env } from "node:process";
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => {
	if (argv.includes("deploy") && !env.PLANNER_HOSTNAME) {
		throw new Error(
			"Set PLANNER_HOSTNAME before deploying 2do-web so the custom domain is not detached.",
		);
	}
	return {
		worker: {
			name: "2do-web",
			compatibilityDate: "2026-11-17",
			observability: {
				enabled: true,
				// The API Worker records the requests forwarded by this proxy.
				logs: { enabled: true, invocationLogs: false },
				traces: { enabled: true, headSamplingRate: 0.1 },
			},
			entrypoint,
			workersDev: false,
			previewUrls: false,
			...(env.PLANNER_HOSTNAME ? { domains: [env.PLANNER_HOSTNAME] } : {}),
			assets: {
				notFoundHandling: "single-page-application",
				runWorkerFirst: ["/app", "/app/*", "/auth/*", "/api", "/api/*", "/hooks/gmail", "/hooks/google-calendar"],
			},
			env: {
				API: bindings.worker({ worker: "2do-api" }),
				// Development only: forward /api straight to the API dev server,
				// which now runs as its own Vite (Flue) process instead of cf dev.
				API_DEV_URL: bindings.text(mode === "development" ? "http://localhost:5174" : ""),
				ASSETS: bindings.assets(),
			},
		},
	};
});
