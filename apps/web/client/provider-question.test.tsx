import { it, expect } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConversationInbox } from "./conversation-inbox.ts";
import { InboxCard } from "./review-inbox.tsx";
import { renderToStaticMarkup } from "react-dom/server";
import { ProviderQuestion, providerFormValues, providerUrl } from "./provider-question.tsx";
import { defaultReplyTarget, itemReplyTarget, routeChatReply } from "./agent-inbox-api.ts";
import type { InboxItem } from "@2do/api/agent-inbox";

const request = {
  mode: "form" as const,
  provider: "Test calendar",
  message: "Choose what to attach",
  fields: [
    { name: "count", label: "Count", type: "integer" as const, required: true, min: 1, max: 10 },
    { name: "include", label: "Include details", type: "boolean" as const, required: true },
    { name: "optional", label: "Optional note", type: "string" as const, required: false },
    {
      name: "color",
      label: "Color",
      type: "string" as const,
      required: true,
      options: ["blue", "red"],
      optionLabels: ["Ocean blue", "Red"],
    },
  ],
};
it("previews typed provider fields and transmits data only when the user submits", () => {
  const html = renderToStaticMarkup(
    <ProviderQuestion
      request={request}
      busy={false}
      respond={() => {
        throw new Error("Unexpected transmission");
      }}
    />,
  );
  expect(html).toContain("Test calendar");
  expect(html).toContain('type="number"');
  expect(html).not.toContain("<select");
  expect(html).toMatch(/(?=[^>]*name="color")[^>]*value="blue"[^>]*\/><span>Ocean blue<\/span>/);
  expect(html).toMatch(/(?=[^>]*name="color")[^>]*value="red"[^>]*\/><span>Red<\/span>/);
  expect(html).toContain("Decline");
  expect(html).toContain("Cancel");
  const input = new FormData();
  input.set("count", "4");
  input.set("include", "false");
  input.set("optional", "");
  input.set("color", "red");
  expect(providerFormValues(request.fields, input)).toEqual({
    count: 4,
    include: false,
    color: "red",
  });
});
it("opens only the displayed HTTPS host and keeps provider consent out of plain chat replies", () => {
  expect(providerUrl("https://example.com/consent", "example.com")).toBe(
    "https://example.com/consent",
  );
  expect(providerUrl("https://elsewhere.example/consent", "example.com")).toBeUndefined();
  expect(providerUrl("https://user@example.com/consent", "example.com")).toBeUndefined();
  const item: InboxItem = {
    id: "q",
    kind: "question",
    title: "Provider",
    body: request.message,
    createdAt: "2027-03-01",
    read: true,
    archived: false,
    changes: [],
    choices: [],
    status: "pending",
    version: 1,
    conversation: "me",
    elicitation: request,
  };
  expect(defaultReplyTarget([item], "me")).toEqual({ kind: "message" });
  expect(routeChatReply("accept", [item], "me", itemReplyTarget(item)).kind).toBe("blocked");
});


it("offers one-click Gmail decisions, keeping persistent permissions behind a separate menu", () => {
  const html = renderToStaticMarkup(<ProviderQuestion busy={false} respond={() => { throw new Error("Unexpected decision"); }}
    request={{ mode: "form", provider: "Google Gmail", message: "Read **<test subject>**?\n\n- *Fixture*\n- ![image](https://example.com/tracking)",
      fields: [{ name: "approval_choice", label: "Allow this read?", type: "string", required: true,
        options: ["ALLOW_ONCE", "ALLOW_TOOL_ALWAYS", "DENY_ONCE"], optionLabels: ["Allow once", "Always allow", "Don't allow"] }] }} />);
  expect(html).not.toContain('type="radio"');
  expect(html).toContain("<strong>&lt;test subject&gt;</strong>");
  expect(html).toContain("<em>Fixture</em>");
  expect(html).not.toContain("<img");
  expect(html).toContain("Allow once");
  expect(html).toContain('aria-label="More approval options"');
  expect(html).toContain("Don&#x27;t allow");
  expect(html).not.toContain('type="submit"');
  expect(html).toContain('aria-label="Dismiss approval"');
  expect(html).not.toContain(">Decline<");
});

it.each([
  ["pending", "Google Gmail is waiting for another response."],
  ["answered", "The next request was also answered."],
] as const)("shows the actual status of a %s follow-up", (status, summary) => {
  const item: InboxItem = {
    id: "previous", kind: "question", title: "Google Gmail", body: "", status: "answered",
    version: 1, read: true, archived: false, createdAt: "2026-12-01", choices: [], changes: [],
    elicitation: { ...request, provider: "Google Gmail" }, nextItemId: "next",
    answer: "Continued to the next question.",
  };
  const cards = new Map([["next", { item: { ...item, id: "next", status, nextItemId: undefined }, retry: () => {} }]]);
  const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>
    <ConversationInbox.Provider value={cards}><InboxCard inChat item={item} /></ConversationInbox.Provider>
  </QueryClientProvider>);
  expect(html.includes("Review next request")).toBe(status === "pending");
  expect(html).not.toContain("View next request");
  expect(html).toContain(summary);
  expect(html).not.toContain("Your answer");
  expect(html).not.toContain("Continue with provider");
});
