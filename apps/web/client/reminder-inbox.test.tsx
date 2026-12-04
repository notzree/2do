import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { InboxCard } from "./review-inbox.tsx";
it("renders an expanded reminder receipt when Agents hydrates Main chat history", () => {
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <InboxCard
        inChat
        item={{
          id: "test-notice",
          taskId: crypto.randomUUID(),
          reminderId: crypto.randomUUID(),
          kind: "notification",
          title: "Follow-up",
          body: "Starts soon",
          createdAt: "2026-12-01T12:00:00Z",
          version: 1,
          read: false,
          archived: false,
          status: "published",
          choices: [],
          changes: [],
        }}
      />
    </QueryClientProvider>,
  );
  expect(html).toContain("Snooze 10 min");
  expect(html).toContain("Dismiss");
});
