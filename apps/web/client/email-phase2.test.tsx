import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { ApprovalSettings } from "./agent-settings.tsx";
import { EmailPlaybookSettings, memoryKey } from "./email-playbook-settings.tsx";
import { InboxCard } from "./review-inbox.tsx";

it("renders structured Email Playbook rules, muted senders, suggestions, and linked Memory preferences", () => {
  const client = new QueryClient();
  client.setQueryData(memoryKey, {
    automatic: false,
    handling: [
      { event: "email.received", revision: 1, text: "Sign drafts 'Best, Alex'.", source: null },
    ],
    preferences: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        topic: "schedule",
        text: "No meetings before 10am",
        updatedAt: "2026-12-03T12:00:00Z",
        source: null,
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        topic: "work",
        text: "My manager is Priya Patel",
        updatedAt: "2026-12-03T12:00:00Z",
        source: null,
      },
      {
        id: "33333333-3333-4333-8333-333333333333",
        topic: "general",
        text: "Unrelated general note",
        updatedAt: "2026-12-03T12:00:00Z",
        source: null,
      },
    ],
    emailPlaybook: {
      revision: 3,
      rules: [
        {
          id: "44444444-4444-4444-8444-444444444444",
          label: "Interview prep",
          enabled: true,
          priority: 90,
          match: {
            senders: ["@acmecorp.com"],
            semanticCondition: "Interview invitation or technical screen",
          },
          action: "notify_now",
          instruction: "Propose a prep task due the day before.",
          hitCount: 4,
          lastMatchedAt: "2026-12-03T15:00:00Z",
          source: null,
          updatedAt: "2026-12-03T15:00:00Z",
        },
      ],
      mutedSenders: ["@substack.com"],
      suggestedMutes: [{ sender: "alerts@jira.test", dismissals: 3 }],
    },
  });

  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <EmailPlaybookSettings />
    </QueryClientProvider>,
  );

  expect(html).toContain("Email Playbook");
  expect(html).toContain("Interview prep");
  expect(html).toContain("Notify immediately");
  expect(html).toContain("Matched 4×");
  expect(html).toContain("@acmecorp.com");
  expect(html).toContain("Propose a prep task due the day before.");
  expect(html).toContain("@substack.com");
  expect(html).toContain("alerts@jira.test");
  expect(html).toContain("dismissed 3 emails");
  expect(html).toContain("No meetings before 10am");
  expect(html).toContain("My manager is Priya Patel");
  expect(html).not.toContain("Unrelated general note");
});

it("renders email approval controls with external email sending locked to always ask", () => {
  const client = new QueryClient();
  client.setQueryData(["planner", "agent-approval"], {
    revision: 1,
    rules: [{ effect: "local-create", origin: "email", mode: "allow" }],
  });

  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ApprovalSettings />
    </QueryClientProvider>,
  );

  expect(html).toContain("When triggered by incoming email");
  expect(html).toContain("Save Gmail drafts");
  expect(html).toContain("Always ask for approval");
  expect(html).toContain("External messages and connected account changes triggered by incoming email always require your review.");
});

it("renders email context, Teach 2do controls, and repeated-dismissal mute prompt on email InboxCard", () => {
  const client = new QueryClient();
  client.setQueryData(memoryKey, {
    automatic: false,
    handling: [],
    preferences: [],
    emailPlaybook: {
      revision: 1,
      rules: [],
      mutedSenders: [],
      suggestedMutes: [{ sender: "digest@vendor.test", dismissals: 3 }],
    },
  });

  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <InboxCard
        detailed
        item={{
          id: "mail-card-1",
          kind: "proposal",
          title: "Review vendor report",
          body: "Weekly metrics ready.",
          createdAt: "2026-12-03T12:00:00Z",
          version: 1,
          read: true,
          archived: false,
          status: "rejected",
          changes: [],
          choices: [],
          source: "https://mail.google.com/mail/#all/thread-1",
          emailMeta: {
            sender: "Vendor Bot <digest@vendor.test>",
            subject: "Weekly Vendor Digest",
            provider: "gmail",
          },
        }}
      />
    </QueryClientProvider>,
  );

  expect(html).toContain("From Vendor Bot &lt;digest@vendor.test&gt;");
  expect(html).toContain("Subject: Weekly Vendor Digest");
  expect(html).toContain("Open source email in Gmail");
  expect(html).toContain("Teach 2do…");
  expect(html).toContain("Always ignore digest@vendor.test");
  expect(html).toContain("Digest digest@vendor.test instead");
  expect(html).toContain("Create custom rule in Main…");
  expect(html).toContain("dismissed 3 emails");
  expect(html).toContain("Mute sender");
});
