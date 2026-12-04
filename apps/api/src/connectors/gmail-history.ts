import {
  Client, ProtocolError, ProtocolErrorCode, StreamableHTTPClientTransport, isInputRequiredResult,
} from "@modelcontextprotocol/client";
import { gmail } from "@googleapis/gmail";
import type { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import type { PlannerAiBinding } from "../workers-ai.ts";
import { providerQuestion, providerResponse, UnsupportedElicitation, type ElicitationRound } from "../mcp/elicitation-client.ts";
import type { ElicitationReply, McpContinuation } from "../interfaces/elicitation.ts";
import type { GmailCheckpoint, MailSearchScope, MailCursor } from "../interfaces/gmail-search.ts";
export type { MailSearchScope, MailCursor } from "../interfaces/gmail-search.ts";
import { mailModel } from "../agents/email-triage.ts";

const endpoint = new URL("https://gmailmcp.googleapis.com/mcp/v1");
const googleRpcError = z.object({
  status: z.string().optional(),
  message: z.string().optional(),
  details: z.array(z.unknown()).optional(),
});
const errorInfo = z.object({
  "@type": z.literal("type.googleapis.com/google.rpc.ErrorInfo"),
  reason: z.string().regex(/^[a-zA-Z0-9_]{1,100}$/),
});

export class GmailToolError extends Error {}

function gmailToolError(tool: string, metadata: unknown, text?: string) {
  const parsed = googleRpcError.safeParse(metadata);
  const status = parsed.success ? parsed.data : undefined;
  const reasons = (status?.details ?? []).flatMap(detail => {
    const info = errorInfo.safeParse(detail);
    return info.success ? [info.data.reason] : [];
  });
  // Error results can contain arbitrary blocks. Only use Google's error message,
  // never the arguments, successful results, or nested metadata in the transcript.
  const diagnostic = status?.message || text || "";
  const message = diagnostic.replace(/\s+/g, " ").trim()
    .replace(/Bearer\s+\S+|https?:\/\/\S+|[\w.+-]+@[\w.-]+|\b[a-f\d]{12,}\b/gi, "[redacted]")
    .slice(0, 500);
  const label = [status?.status, ...reasons].filter(Boolean).join(" ");
  return new GmailToolError([`Google Gmail MCP ${tool} failed`, label, message].filter(Boolean).join(" — "));
}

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

export const gmailProvider = "gmailmcp.googleapis.com";
const googleApproval = { id: gmailProvider, name: "Google Gmail", consentOrigins: new Set<string>() };
export class GmailReadDenied extends Error {}
type MailApprovalContext = {
  workflow: string;
  generation: string;
  turn: string;
  page: number;
  resume?: { continuation: McpContinuation; reply: ElicitationReply };
};
export async function searchGoogleMail(
  auth: OAuth2Client,
  scope: MailSearchScope,
  active: () => boolean,
  cursor?: MailCursor,
  approval?: MailApprovalContext,
) {
  const check = () => {
    if (!active()) throw new Error("Gmail access for this request has ended.");
  };
  check();
  const access = await auth.getAccessToken();
  if (!access.token) throw new Error("Reconnect Gmail to search your mailbox.");
  const prior = approval?.resume;
  const state: GmailCheckpoint = prior?.continuation.gmail ? structuredClone(prior.continuation.gmail) : {
    generation: approval?.generation ?? "", turn: approval?.turn ?? "", page: approval?.page ?? 0,
    scope, threads: cursor?.threads, threadPage: cursor?.threadPage, messagePage: cursor?.messagePage,
    scanned: 0, read: 0, messages: [],
  };
  let pending = prior;
  let question: Extract<ElicitationRound, { kind: "question" }> | undefined;
  const pauseForApproval = Symbol("pause Gmail read");
  const client = new Client({ name: "twodo", version: "1.0.0" }, {
    capabilities: { elicitation: { form: {} } },
    versionNegotiation: { mode: { pin: "2026-07-28" } },
    inputRequired: { autoFulfill: false },
  });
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
      const saved = pending?.continuation;
      if (saved && (saved.tool !== name || saved.provider !== gmailProvider || saved.workflow !== approval?.workflow ||
          JSON.stringify(saved.args) !== JSON.stringify(args)))
        throw new UnsupportedElicitation("The pending Gmail operation changed. Start a new search.");
      const params = { name, arguments: args, ...(saved && pending && providerResponse(saved, pending.reply)) };
      const r = await client.request({ method: "tools/call", params }, { allowInputRequired: true })
        .catch((error: unknown) => {
          if (error instanceof ProtocolError) {
            if (error.code === ProtocolErrorCode.MissingRequiredClientCapability)
              throw new UnsupportedElicitation("Google requires an approval capability this client could not provide.");
            if (saved && error.code === ProtocolErrorCode.InvalidParams)
              throw new UnsupportedElicitation("Google could not validate the saved approval. Start a new Gmail search.");
          }
          throw error;
        });
      check();
      const reply = pending?.reply;
      pending = undefined;
      if (reply && (reply.action !== "accept" || reply.values?.approval_choice === "DENY_ONCE"))
        throw new GmailReadDenied("Gmail access was declined or canceled for this search.");
      if (isInputRequiredResult(r)) {
        if (!approval || !r.requestState) throw new UnsupportedElicitation("Google did not provide a resumable Gmail approval.");
        console.info({ event: "gmail_mcp_approval", stage: "requested", tool: name });
        question = providerQuestion(r, googleApproval, { workflow: approval.workflow, tool: name, args },
          new Set(["approval_choice"]), (prior?.continuation.round ?? 0) + 1, 64);
        if (question.view.mode !== "form" || question.view.fields.length !== 1 ||
            !question.view.fields[0].required || !question.view.fields[0].options?.length)
          throw new UnsupportedElicitation("Google returned an unsupported Gmail approval form.");
        question.continuation.gmail = state;
        throw pauseForApproval;
      }
      if (r.isError) {
        const text = r.content.find(block => block.type === "text")?.text;
        throw gmailToolError(name, r._meta?.["google.com/error"], text);
      }
      if (r.structuredContent) return r.structuredContent;
      const block = r.content.find((v) => v.type === "text");
      if (block?.type !== "text") throw new Error("Missing Gmail result.");
      return JSON.parse(block.text) as unknown;
    }
    if (!state.threads) {
      const matches = threads.parse(await call("search_threads", {
        query: scope.query, pageSize: 20, view: "THREAD_VIEW_IDS_ONLY",
      }));
      state.threads = matches.threads.map(t => t.id);
      state.threadPage = matches.nextPageToken;
    }
    const allowed = new Set(state.threads);
    if (!allowed.size && !state.threadPage) return { messages: [], more: false };
    // Resolve matching message IDs so reading a whole thread cannot expose unrelated siblings.
    if (!state.candidates) {
      check();
      const { data } = await gmail({ version: "v1", auth, timeout: 12000, retry: false }).users.messages.list({
        userId: "me", q: scope.query, maxResults: 8, pageToken: state.messagePage,
        fields: "messages(id,threadId),nextPageToken",
      });
      check();
      state.candidates = (data.messages ?? []).flatMap(m => m.id && m.threadId ? [{ id: m.id, threadId: m.threadId }] : []);
      state.nextPage = data.nextPageToken ?? undefined;
    }
    while (state.threadPage && state.scanned < 5 && state.candidates.some(m => !allowed.has(m.threadId))) {
      const batch = threads.parse(await call("search_threads", {
        query: scope.query, pageSize: 50, pageToken: state.threadPage, view: "THREAD_VIEW_IDS_ONLY",
      }));
      for (const t of batch.threads) allowed.add(t.id);
      state.threads = [...allowed];
      state.threadPage = batch.nextPageToken;
      state.scanned++;
    }
    const selected = state.candidates.filter(m => allowed.has(m.threadId));
    const requestedIds = new Set(selected.map(m => m.id));
    const targets = scope.thread ? [...new Set(selected.map(m => m.threadId))] : [...requestedIds];
    const messageFormat = scope.body ? "PLAIN_TEXT" : "MINIMAL";
    for (; state.read < targets.length; state.read++) {
      const id = targets[state.read];
      const rows = scope.thread
        ? z.object({ messages: z.array(message).default([]) }).parse(
            await call("get_thread", { threadId: id, messageFormat })).messages.filter(m => requestedIds.has(m.id))
        : [message.parse(await call("get_message", { messageId: id, messageFormat }))].filter(m => m.id === id);
      for (const m of rows) state.messages.push({ ...m, plaintextBody: m.plaintextBody?.slice(0, 5000) });
    }
    check();
    return {
      messages: state.messages,
      more: !!state.nextPage,
      cursor: state.nextPage
        ? { messagePage: state.nextPage, threadPage: state.threadPage, threads: [...allowed].slice(-1000) }
        : undefined,
    };
  } catch (error) {
    if (error === pauseForApproval && question) return { question };
    throw error;
  } finally {
    await client.close();
  }
}
