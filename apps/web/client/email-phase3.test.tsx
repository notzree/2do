import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { AgentConnections } from "./agent-connections.tsx";
import { InboxCard } from "./review-inbox.tsx";

it("renders separate Save Gmail drafts and Propose replies to send toggles in Agents settings", () => {
  const client = new QueryClient();
  client.setQueryData(["planner", "agent-connections", "gmail"], {
    configured: true,
    account: null,
    reconnectRequired: false,
    error: null,
  });
  client.setQueryData(["planner", "connections", "gmail"], {
    configured: true,
    account: "user@example.test",
    directions: { importEvents: false, exportEvents: false },
    mailSuggestions: true,
    mailComposeAuthorized: true,
    mailCapabilities: { draft: true, send: false },
    lastSync: null,
    error: null,
  });
  client.setQueryData(["planner", "connections", "google-health"], {
    configured: true,
    account: null,
    directions: { importEvents: false, exportEvents: false },
    lastSync: null,
    error: null,
  });

  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AgentConnections />
    </QueryClientProvider>,
  );
  expect(html).toContain("Drafting &amp; replying");
  expect(html).toContain("Save Gmail drafts");
  expect(html).toContain("Propose replies to send");
});

it("renders inline-editable email reply preview card with recipient warning and Approve & Send / Save as Draft actions", () => {
  const client = new QueryClient();
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <InboxCard
        detailed
        item={{
          id: "connector-email-1",
          kind: "proposal",
          title: "Reply via Gmail: Re: Intro call?",
          body: "Prepared a reply for your review before sending.",
          createdAt: "2026-12-03T18:00:00Z",
          version: 1,
          read: false,
          archived: false,
          status: "pending",
          changes: [],
          choices: [],
          source: "connector",
          emailPreview: {
            account: "alex@example.test",
            mode: "send",
            to: ["jordan@partner.test", "new@external.test"],
            cc: [],
            subject: "Re: Intro call?",
            body: "Friday 11am works on my end. Best, Alex",
            newRecipients: ["new@external.test"],
            allowSend: true,
          },
        }}
      />
    </QueryClientProvider>,
  );

  expect(html).toContain("New recipient not on the original thread: new@external.test");
  expect(html).toContain('aria-label="Email subject"');
  expect(html).toContain('aria-label="Email body"');
  expect(html).toContain("Approve &amp; Send");
  expect(html).toContain("Save as Draft");
  expect(html).toContain("Reject");
});

it("renders stale-thread recovery banner and settled Gmail draft link", () => {
  const client = new QueryClient();
  const staleHtml = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <InboxCard
        detailed
        item={{
          id: "connector-stale-1",
          kind: "proposal",
          title: "Reply via Gmail: Re: Intro call?",
          body: "A newer reply arrived in this thread.",
          createdAt: "2026-12-03T18:00:00Z",
          version: 1,
          read: true,
          archived: false,
          status: "failed",
          changes: [],
          choices: [],
          source: "connector",
          emailPreview: {
            account: "alex@example.test",
            mode: "send",
            to: ["jordan@partner.test"],
            cc: [],
            subject: "Re: Intro call?",
            body: "Wednesday works!",
            newRecipients: [],
            threadStale: true,
            allowSend: true,
          },
        }}
      />
    </QueryClientProvider>,
  );
  expect(staleHtml).toContain("A newer reply arrived in this thread");
  expect(staleHtml).toContain("Send anyway");
  expect(staleHtml).toContain("Save as Draft instead");

  const draftedHtml = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <InboxCard
        detailed
        item={{
          id: "connector-draft-1",
          kind: "proposal",
          title: "Save Gmail draft: Re: Recruiter note",
          body: "Draft saved in Gmail.",
          createdAt: "2026-12-03T18:00:00Z",
          version: 1,
          read: true,
          archived: false,
          status: "applied",
          changes: [],
          choices: [],
          source: "connector",
          emailPreview: {
            account: "alex@example.test",
            mode: "draft",
            to: ["recruiter@corp.test"],
            cc: [],
            subject: "Re: Recruiter note",
            body: "Not looking right now.",
            newRecipients: [],
            draftId: "dr-1",
            draftUrl: "https://mail.google.com/mail/#drafts?compose=dr-1",
            allowSend: false,
          },
        }}
      />
    </QueryClientProvider>,
  );
  expect(draftedHtml).toContain("Open draft in Gmail ↗");
  expect(draftedHtml).toContain("https://mail.google.com/mail/#drafts?compose=dr-1");
});
