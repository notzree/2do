import { resolve } from "node:path";
import { markdownImportPlugin } from "@flue/vite/internal";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
  test: { include: ["formal/everystate/witnesses/worker.test.ts"], maxWorkers: 1 },
  plugins: [markdownImportPlugin(), cloudflareTest({ wrangler: { configPath: resolve("apps/api/test/wrangler.json") } })],
});
