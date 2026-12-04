import { lazy, Suspense } from "react";
import type { AgentLocation } from "./agents-navigation.ts";
import { ErrorBoundary } from "./error-boundary.tsx";

const Chatbar = lazy(() => import("./chatbar.tsx").then(m => ({ default: m.Chatbar })));

export function LazyChatbar({ route }: { route?: AgentLocation }) {
  return (
    <ErrorBoundary label="Chat" resetKey={route ? `${route.page}:${route.id ?? ""}` : "sidebar"}>
      <Suspense fallback={<p role="status">Opening chat…</p>}>
        <Chatbar route={route} />
      </Suspense>
    </ErrorBoundary>
  );
}
