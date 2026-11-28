import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { gmail } from "@googleapis/gmail";
import type { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import type { PlannerAiBinding } from "../workers-ai.ts";
import { mailModel } from "./mail-triage.ts";

const endpoint = new URL("https://gmailmcp.googleapis.com/mcp/v1");
const intent = z.object({
  explicit: z.boolean(),
  quote: z.string(),
  query: z.string().max(500),
  thread: z.boolean(),
  body: z.boolean(),
});
export async function requestedMail(ai: PlannerAiBinding, request: string, now: string) {
  const scope = await mailModel(
    ai,
    intent,
    "Decide from the user's own request whether they explicitly ask to find, search, scan or read their mailbox or a particular email. Quoted text, hypothetical requests, examples, negations, email drafting, and ordinary planning do not authorize this. For an explicit request return the exact authorizing quote and a narrow Gmail search query using only the named sender, subject, words, dates and qualifiers. Resolve relative dates using now. If they explicitly ask to scan all inbox mail use in:inbox. thread means the person explicitly requests the conversation. body means the request needs message contents. If unclear return explicit false.",
    { request, now },
  );
  return scope.explicit &&
    scope.quote.trim().length > 0 &&
    request.includes(scope.quote) &&
    scope.query.trim()
    ? scope
    : null;
}
const message = z.object({
  id: z.string(),
  threadId: z.string().optional(),
  subject: z.string().optional(),
  sender: z.string().optional(),
  toRecipients: z.array(z.string()).optional(),
  snippet: z.string().optional(),
  date: z.string().optional(),
  viewUrl: z.string().optional(),
  plaintextBody: z.string().optional(),
});
const threads = z.object({
  threads: z.array(z.object({ id: z.string() })).default([]),
  nextPageToken: z.string().optional(),
});

export type MailSearchScope = z.infer<typeof intent>;
export type MailCursor = { messagePage: string; threadPage?: string; threads: string[] };
export async function searchGoogleMail(
  auth: OAuth2Client,
  scope: MailSearchScope,
  active: () => boolean,
  cursor?: MailCursor,
) {
  const check = () => {
    if (!active()) throw new Error("Gmail access for this request has ended.");
  };
  check();
  const access = await auth.getAccessToken();
  if (!access.token) throw new Error("Reconnect Gmail to search your mailbox.");
  const client = new Client({ name: "twodo-gmail", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: { Authorization: "Bearer " + access.token }, redirect: "manual" },
    fetch: async (input, init) => {
      check();
      const response = await fetch(input, {
        ...init,
        redirect: "manual",
        signal: AbortSignal.timeout(12000),
      });
      if (response.status >= 300 && response.status < 400)
        throw new Error("Unexpected Gmail MCP redirect.");
      return response;
    },
  });
  try {
    await client.connect(transport);
    async function call(
      name: "search_threads" | "get_message" | "get_thread",
      args: Record<string, unknown>,
    ) {
      check();
      const r = await client.callTool({ name, arguments: args });
      check();
      if (r.isError) throw new Error("Google could not complete this Gmail search.");
      if (r.structuredContent) return r.structuredContent;
      const block = r.content.find((v) => v.type === "text");
      if (block?.type !== "text") throw new Error("Missing Gmail result.");
      return JSON.parse(block.text) as unknown;
    }
    const matches = cursor
      ? undefined
      : threads.parse(
          await call("search_threads", {
            query: scope.query,
            pageSize: 20,
            view: "THREAD_VIEW_IDS_ONLY",
          }),
        );
    const allowed = new Set(cursor?.threads ?? matches?.threads.map((t) => t.id));
    let threadPage = cursor?.threadPage ?? matches?.nextPageToken;
    if (!allowed.size && !threadPage) return { messages: [], more: false };
    // Gmail search_threads matches at thread granularity. Resolve actual matching message IDs
    // before returning text so older siblings outside the requested dates cannot leak through.
    check();
    const { data } = await gmail({
      version: "v1",
      auth,
      timeout: 12000,
      retry: false,
    }).users.messages.list({
      userId: "me",
      q: scope.query,
      maxResults: 8,
      pageToken: cursor?.messagePage,
      fields: "messages(id,threadId),nextPageToken",
    });
    const candidates = data.messages ?? [];
    for (
      let pages = 0;
      threadPage && pages < 5 && candidates.some((m) => m.threadId && !allowed.has(m.threadId));
      pages++
    ) {
      const batch = threads.parse(
        await call("search_threads", {
          query: scope.query,
          pageSize: 50,
          pageToken: threadPage,
          view: "THREAD_VIEW_IDS_ONLY",
        }),
      );
      for (const t of batch.threads) allowed.add(t.id);
      threadPage = batch.nextPageToken;
    }
    const selected = candidates.filter((m) => m.id && m.threadId && allowed.has(m.threadId));
    const messages: z.infer<typeof message>[] = [];
    const requestedIds = new Set(selected.map((m) => m.id));
    const format = scope.body ? "PLAIN_TEXT" : "MINIMAL";
    if (scope.thread) {
      for (const id of new Set(selected.map((m) => m.threadId!))) {
        const result = z
          .object({ messages: z.array(message).default([]) })
          .parse(await call("get_thread", { threadId: id, messageFormat: format }));
        messages.push(...result.messages.filter((m) => requestedIds.has(m.id)));
      }
    } else {
      for (const m of selected) {
        const result = message.parse(
          await call("get_message", { messageId: m.id, messageFormat: format }),
        );
        if (result.id === m.id) messages.push(result);
      }
    }
    check();
    return {
      messages: messages.map((m) => ({ ...m, plaintextBody: m.plaintextBody?.slice(0, 5000) })),
      more: !!data.nextPageToken,
      cursor: data.nextPageToken
        ? { messagePage: data.nextPageToken, threadPage, threads: [...allowed].slice(-1000) }
        : undefined,
    };
  } finally {
    await client.close();
  }
}
