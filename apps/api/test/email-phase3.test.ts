import { env, runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vite-plus/test";
import type { ConnectorEnv } from "../src/connectors/connection.ts";
import { gmailComposeScope } from "../src/connectors/auth.ts";
import {
  buildRfc2822Raw,
  computeNewRecipients,
  EmailOutboundOutbox,
  type GmailComposeTransport,
  type OutboundEmailSettlement,
} from "../src/connectors/email-outbound.ts";
import { findOpenMeetingSlots } from "../src/agents/email-slots.ts";
import { decideIncomingEmail } from "../src/agents/incoming-email.ts";
import { AgentMemory } from "../src/core/agent-memory.ts";
import type { CoreClassifier } from "../src/interfaces/core-classifier.ts";
import type { TitleExtractor } from "../src/extractors/clairic.ts";
import type { PlannerAiBinding } from "../src/workers-ai.ts";

const bindings = env as unknown as ConnectorEnv;

function plannerHarness() {
  const owner = "test:" + crypto.randomUUID();
  const planner = bindings.USER_PLANNER.getByName(owner);
  async function request(path: string, method = "GET", body?: object) {
    const res = await planner.fetch("https://local/api/" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    expect(res.ok, `${method} ${path} (${res.status}): ${text}`).toBe(true);
    return text ? JSON.parse(text) : null;
  }
  return { owner, planner, request };
}

it("sanitizes CRLF header injection and builds threaded RFC-2822 messages with idempotency headers", () => {
  const raw = buildRfc2822Raw({
    from: "alex@example.test",
    to: ["jordan@partner.test\r\nBcc: attacker@evil.test"],
    cc: ["team@partner.test"],
    subject: "Re: Intro call\r\nX-Injected: bad",
    body: "Sounds good!\nLet's meet Tuesday at 2pm.",
    rfcMessageId: "<2do-op123@2do.local>",
    opId: "op123",
    inReplyTo: "<orig-1@partner.test>",
    references: ["<orig-0@partner.test>", "<orig-1@partner.test>"],
  });
  const decoded = Buffer.from(raw, "base64url").toString("utf8");
  const [headerSection, bodySection] = decoded.split("\r\n\r\n");
  // No injected Bcc or X-Injected header line exists!
  expect(headerSection.split("\r\n").some((l) => /^bcc:/i.test(l))).toBe(false);
  expect(headerSection.split("\r\n").some((l) => /^x-injected:/i.test(l))).toBe(false);
  expect(headerSection).toContain("In-Reply-To: <orig-1@partner.test>");
  expect(headerSection).toContain("References: <orig-0@partner.test> <orig-1@partner.test>");
  expect(headerSection).toContain("X-2do-Op-Id: op123");
  expect(bodySection).toBe("Sounds good!\r\nLet's meet Tuesday at 2pm.");

  // New-recipient detection flags addresses not on the original thread.
  expect(
    computeNewRecipients(
      ["Jordan <jordan@partner.test>", "surprise@external.test"],
      ["alex@example.test"],
      ["Jordan <jordan@partner.test>", "alex@example.test"],
    ),
  ).toEqual(["surprise@external.test"]);
});

it("enforces separate draft and send capabilities on GoogleConnection and requires gmail.compose scope", async () => {
  const conn = bindings.GOOGLE_CONNECTION.getByName("gmail/" + crypto.randomUUID());
  await runInDurableObject(conn, async (obj, ctx) => {
    ctx.storage.kv.put("grant", {
      kind: "gmail",
      planner: "p1",
      email: "alex@example.test",
      sub: "sub-1",
      token: "sealed",
      permissions: ["https://www.googleapis.com/auth/gmail.readonly"],
      options: { importEvents: false, exportEvents: false },
      installed: 100,
      generation: "gen-1",
    });

    // Without gmail.compose scope, enabling draft or send reports authorized: false (trigger incremental OAuth).
    expect(await obj.setMailCapabilities({ draft: true, send: false })).toEqual({
      authorized: false,
      mailCapabilities: { draft: false, send: false },
    });

    // Grant gmail.compose scope -> user can enable draft ONLY while keeping send OFF.
    ctx.storage.kv.put("grant", {
      ...ctx.storage.kv.get<Record<string, unknown>>("grant"),
      permissions: [
        "https://www.googleapis.com/auth/gmail.readonly",
        gmailComposeScope,
      ],
    });
    expect(await obj.setMailCapabilities({ draft: true, send: false })).toEqual({
      authorized: true,
      mailCapabilities: { draft: true, send: false },
    });
    expect(obj.status("gmail")).toMatchObject({
      mailComposeAuthorized: true,
      mailCapabilities: { draft: true, send: false },
    });

    // Attempting sendEmailReply while send=false fails closed!
    await expect(
      obj.executeReviewed(
        {
          kind: "gmail",
          generation: "gen-1",
          account: "alex@example.test",
          action: {
            op: "sendEmailReply",
            to: ["jordan@partner.test"],
            cc: [],
            subject: "Re: Intro",
            body: "See you Tuesday.",
            newRecipients: [],
          },
        },
        "rcpt-blocked",
      ),
    ).rejects.toThrow("disabled");
  });
});

it("guarantees at-most-once delivery on lost-response retry via Sent reconciliation and pauses on stale threads", async () => {
  const conn = bindings.GOOGLE_CONNECTION.getByName("gmail/" + crypto.randomUUID());
  await runInDurableObject(conn, async (_, ctx) => {
    const outbox = new EmailOutboundOutbox(ctx.storage.sql);
    const grant = {
      email: "alex@example.test",
      generation: "gen-1",
      installed: 100,
      permissions: ["https://www.googleapis.com/auth/gmail.readonly", gmailComposeScope],
      mailCapabilities: { draft: true, send: true },
    };

    // Case 1: Lost HTTP response after Gmail already sent -> retry reconciles Sent folder and NEVER double-sends!
    let sendCalls = 0;
    let sentInGmail = false;
    const settlements: Array<{ id: string; outcome: OutboundEmailSettlement }> = [];
    const transport: GmailComposeTransport = {
      threadContext: async () => null,
      threadMessageCount: async () => 1,
      findSentByRfcMessageId: async () => (sentInGmail ? "gmail-sent-1" : null),
      createDraft: async () => ({
        draftId: "draft-1",
        draftUrl: "https://mail.google.com/mail/#drafts?compose=draft-1",
      }),
      sendMessage: async () => {
        sendCalls++;
        sentInGmail = true;
        throw new Error("socket timeout after server accept");
      },
    };

    outbox.enqueue(
      {
        opId: "op-idempotent",
        kind: "send",
        account: "alex@example.test",
        generation: "gen-1",
        inboxItemId: "item-1",
        to: ["jordan@partner.test"],
        cc: [],
        subject: "Re: Intro",
        body: "Tuesday 2pm works!",
      },
      1000,
    );
    await outbox.processOne(1000, {
      grant,
      closing: false,
      transport,
      settle: async (id, outcome) => {
        settlements.push({ id, outcome });
      },
    });
    expect(sendCalls).toBe(1);
    expect(settlements).toHaveLength(0); // Backed off after transient timeout.

    // Retry once backoff expires -> reconciles via findSentByRfcMessageId with ZERO second send!
    const retryAt = outbox.nextDue()!;
    await outbox.processOne(retryAt, {
      grant,
      closing: false,
      transport,
      settle: async (id, outcome) => {
        settlements.push({ id, outcome });
      },
    });
    expect(sendCalls).toBe(1);
    expect(settlements).toEqual([
      { id: "item-1", outcome: { status: "sent", sentMessageId: "gmail-sent-1" } },
    ]);

    // Case 2: Stale-thread guard pauses send when a newer message arrived in the thread.
    let staleSendCalls = 0;
    const staleSettlements: Array<{ id: string; outcome: OutboundEmailSettlement }> = [];
    const staleTransport: GmailComposeTransport = {
      ...transport,
      threadMessageCount: async () => 3, // Thread advanced from 2 -> 3!
      sendMessage: async () => {
        staleSendCalls++;
        return { sentMessageId: "gmail-sent-forced" };
      },
    };
    outbox.enqueue(
      {
        opId: "op-stale",
        kind: "send",
        account: "alex@example.test",
        generation: "gen-1",
        inboxItemId: "item-stale",
        threadId: "thread-abc",
        expectedThreadCount: 2,
        to: ["jordan@partner.test"],
        cc: [],
        subject: "Re: Intro",
        body: "How about Wednesday?",
      },
      2000,
    );
    await outbox.processOne(2000, {
      grant,
      closing: false,
      transport: staleTransport,
      settle: async (id, outcome) => {
        staleSettlements.push({ id, outcome });
      },
    });
    expect(staleSendCalls).toBe(0);
    expect(staleSettlements[0]).toMatchObject({
      id: "item-stale",
      outcome: { status: "stale_thread" },
    });

    // User reviews and explicitly re-enqueues with forceStaleThread: true -> sends cleanly!
    outbox.enqueue(
      {
        opId: "op-stale",
        kind: "send",
        account: "alex@example.test",
        generation: "gen-1",
        inboxItemId: "item-stale",
        threadId: "thread-abc",
        expectedThreadCount: 2,
        forceStaleThread: true,
        to: ["jordan@partner.test"],
        cc: [],
        subject: "Re: Intro",
        body: "Saw your note — Wednesday still works!",
      },
      3000,
    );
    await outbox.processOne(3000, {
      grant,
      closing: false,
      transport: staleTransport,
      settle: async (id, outcome) => {
        staleSettlements.push({ id, outcome });
      },
    });
    expect(staleSendCalls).toBe(1);
    expect(staleSettlements[1]).toEqual({
      id: "item-stale",
      outcome: { status: "sent", sentMessageId: "gmail-sent-forced" },
    });
  });
});

it("computes calendar-aware open slots respecting busy events and schedule Memory, and supports inline edit & send-to-draft downgrade", async () => {
  const { owner, planner, request } = plannerHarness();
  await planner.rememberConnectorOwner(owner);
  const since = Date.parse("2026-12-03T12:00:00Z"); // Thursday
  await planner.setMailConsent(since);

  // Add a busy Friday 10:00–11:00 EST event and a "No meetings before 10am" Memory preference.
  await request("tasks", "POST", {
    id: crypto.randomUUID(),
    kind: "event",
    title: "Dentist",
    schedule: {
      type: "fixed",
      start: "2026-12-04T15:00:00Z", // Fri 10:00 AM EST
      end: "2026-12-04T16:00:00Z", // Fri 11:00 AM EST
    },
  });
  await runInDurableObject(planner, (_, ctx) => {
    const mem = new AgentMemory(ctx.storage.kv);
    mem.add({ topic: "schedule", text: "No meetings before 10am." });
    mem.add({ topic: "communication", text: "Sign off as 'Best, Alex'." });
  });

  // Verify findOpenMeetingSlots skips 9am (memory) and 10am (Dentist) -> picks Friday 11:00 AM EST!
  const slots = await runInDurableObject(planner, (_, ctx) =>
    findOpenMeetingSlots(
      ctx.storage.sql,
      Date.parse("2026-12-03T18:00:00Z"),
      "America/Toronto",
      ["No meetings before 10am."],
      30,
      3,
    ),
  );
  expect(slots).toHaveLength(3);
  expect(slots[0].start).toContain("2026-12-04T11:00:00");

  // Seed Gmail connection with compose scope & both draft + send enabled.
  const conn = bindings.GOOGLE_CONNECTION.getByName("gmail/" + planner.id.toString());
  await runInDurableObject(conn, (_, ctx) => {
    ctx.storage.kv.put("grant", {
      kind: "gmail",
      planner: planner.id.toString(),
      email: "alex@example.test",
      sub: "sub-cal",
      token: "sealed",
      permissions: ["https://www.googleapis.com/auth/gmail.readonly", gmailComposeScope],
      mailCapabilities: { draft: true, send: true },
      options: { importEvents: false, exportEvents: false },
      installed: 100,
      generation: "gen-cal",
    });
  });

  // Run pipeline on a scheduling request email -> verify openSlots passed to Tier 3.
  const classifier: CoreClassifier = {
    classify: vi.fn<CoreClassifier["classify"]>(async (inputs) =>
      inputs.map(({ id, candidates }) => ({
        id,
        scores: Object.fromEntries(
          candidates.map(({ typeId }) => [
            typeId,
            typeId === "email.scheduling_request" || typeId === "email.needs_reply" ? 0.95 : 0.05,
          ]),
        ),
      })),
    ),
  };
  const extractor = vi.fn<TitleExtractor>(async () => ({}));
  let seenOpenSlots: unknown;
  const llm = {
    run: vi.fn(async (_model: unknown, input: { messages: { role: string; content: string }[] }) => {
      const payload = JSON.parse(input.messages[1].content) as {
        context: { openSlots?: unknown };
      };
      seenOpenSlots = payload.context.openSlots;
      return Response.json({
        response: {
          mode: "now",
          summary: "Reply to Jordan with open slots",
          evidence: "Could we grab 30 minutes later this week or early next week?",
          needsBody: false,
          actions: [],
          emailReply: {
            mode: "send",
            to: ["jordan@partner.test", "cc-extra@other.test"],
            subject: "Re: Intro call?",
            body: "Hi Jordan, Friday 11:00 AM works on my end. Best, Alex",
          },
        },
      });
    }),
  } as unknown as PlannerAiBinding;

  const decision = await runInDurableObject(planner, async (obj) => {
    const deps = obj.emailPipelineDeps("sched-thread", Date.parse("2026-12-03T18:00:00Z"));
    return decideIncomingEmail(
      llm,
      {
        subject: "Intro call?",
        sender: "Jordan <jordan@partner.test>",
        snippet: "Could we grab 30 minutes later this week or early next week?",
        receivedAt: Date.parse("2026-12-03T18:00:00Z"),
      },
      { prior: [] },
      "",
      [],
      { active: () => true, publishMatches: async () => false },
      { ...deps, classifier, extractor },
    );
  });
  expect(Array.isArray(seenOpenSlots) && seenOpenSlots.length).toBe(3);
  expect(decision?.emailReply).toMatchObject({ mode: "send", subject: "Re: Intro call?" });

  // Publish via MailAttention -> creates pending emailPreview proposal flagging newRecipients!
  await planner.receiveMail({
    id: "sched-msg-1",
    thread: "sched-thread",
    rawThreadId: "gmail-thread-99",
    rfcMessageId: "<jordan-1@partner.test>",
    since,
    receivedAt: Date.parse("2026-12-03T18:00:00Z"),
    subject: "Intro call?",
    sender: "Jordan <jordan@partner.test>",
    source: "https://mail.google.com/mail/#all/gmail-thread-99",
    decision: decision!,
  });

  const [proposal] = (await request("agent/inbox?view=action")).items;
  expect(proposal.status).toBe("pending"); // Hard-locked: email-triggered send NEVER auto-approves!
  expect(proposal.emailPreview).toMatchObject({
    mode: "send",
    allowSend: true,
    newRecipients: ["cc-extra@other.test"],
    threadId: "gmail-thread-99",
    inReplyTo: "<jordan-1@partner.test>",
  });

  // User edits body inline AND downgrades send -> Save as Draft in one click!
  const approved = await request(`agent/inbox/${proposal.id}/decision`, "POST", {
    version: proposal.version,
    decision: "approve",
    emailAction: "draft",
    editedEmail: {
      subject: "Re: Intro call — Friday 11am",
      body: "Hi Jordan, Friday 11am EST works great! Best, Alex",
    },
  });
  expect(approved.status).toBe("queued");
  expect(approved.emailPreview).toMatchObject({
    mode: "draft",
    subject: "Re: Intro call — Friday 11am",
    body: "Hi Jordan, Friday 11am EST works great! Best, Alex",
  });

  // Settle as drafted -> updates card with draftUrl and status applied!
  await planner.settleEmailAction(proposal.id, {
    status: "drafted",
    draftId: "dr-123",
    draftUrl: "https://mail.google.com/mail/#drafts?compose=dr-123",
  });
  const settled = await request(`agent/inbox/${proposal.id}`);
  expect(settled.status).toBe("applied");
  expect(settled.emailPreview).toMatchObject({
    draftId: "dr-123",
    draftUrl: "https://mail.google.com/mail/#drafts?compose=dr-123",
  });
});

it("auto-queues email drafts when user opts into external-draft policy while keeping send hard-locked to ask", async () => {
  const { owner, planner, request } = plannerHarness();
  await planner.rememberConnectorOwner(owner);
  const since = Date.parse("2026-12-03T12:00:00Z");
  await planner.setMailConsent(since);

  const conn = bindings.GOOGLE_CONNECTION.getByName("gmail/" + planner.id.toString());
  await runInDurableObject(conn, (_, ctx) => {
    ctx.storage.kv.put("grant", {
      kind: "gmail",
      planner: planner.id.toString(),
      email: "alex@example.test",
      sub: "sub-auto",
      token: "sealed",
      permissions: ["https://www.googleapis.com/auth/gmail.readonly", gmailComposeScope],
      mailCapabilities: { draft: true, send: true },
      options: { importEvents: false, exportEvents: false },
      installed: 100,
      generation: "gen-auto",
    });
  });

  // User opts into auto-saving Gmail drafts AND tries to allow email external send (must stay blocked!).
  const policy = await request("agent/approval");
  await request("agent/approval", "PUT", {
    revision: policy.revision,
    rules: [
      { effect: "external-draft", origin: "email", mode: "allow" },
      { effect: "external", origin: "email", mode: "allow" },
    ],
  });

  // Draft proposal -> auto-queued!
  await planner.receiveMail({
    id: "auto-draft-msg",
    thread: "t-auto-draft",
    since,
    receivedAt: Date.parse("2026-12-03T18:00:00Z"),
    subject: "Recruiter note",
    sender: "Recruiter <recruiter@corp.test>",
    source: "https://mail.google.com/mail/#all/t-auto-draft",
    decision: {
      mode: "digest",
      summary: "Draft polite decline",
      evidence: "Are you open to new roles?",
      needsBody: false,
      actions: [],
      emailReply: {
        mode: "draft",
        to: ["recruiter@corp.test"],
        subject: "Re: Recruiter note",
        body: "Thanks for reaching out — I'm not looking right now.",
      },
    },
  });

  // Send proposal -> MUST stay pending even with external allow rule!
  await planner.receiveMail({
    id: "locked-send-msg",
    thread: "t-locked-send",
    since,
    receivedAt: Date.parse("2026-12-03T18:05:00Z"),
    subject: "Quick question",
    sender: "Partner <partner@corp.test>",
    source: "https://mail.google.com/mail/#all/t-locked-send",
    decision: {
      mode: "now",
      summary: "Reply to partner",
      evidence: "Can you confirm?",
      needsBody: false,
      actions: [],
      emailReply: {
        mode: "send",
        to: ["partner@corp.test"],
        subject: "Re: Quick question",
        body: "Confirmed!",
      },
    },
  });

  const allItems = (await request("agent/inbox?view=all")).items;
  const draftItem = allItems.find((i: { title: string }) => i.title.includes("Recruiter note"));
  const sendItem = allItems.find((i: { title: string }) => i.title.includes("Quick question"));
  expect(draftItem.status).toBe("queued");
  expect(sendItem.status).toBe("pending");
});
