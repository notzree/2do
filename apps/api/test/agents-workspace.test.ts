import { env, runInDurableObject } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, it, vi } from "vite-plus/test";
import type { UserPlanner } from "../src/user-planner.ts";
import { stableInboxKey } from "../src/core/agent-keys.ts";
import { AgentsWorkspace } from "../src/core/agents-workspace.ts";
import { WorkspaceDelivery } from "../src/core/workspace-delivery.ts";
import { AgentCalendarReceipts } from "../src/core/agent-calendar-receipts.ts";
import { contextMatches } from "../src/interfaces/agents-workspace.ts";
import { sideConversation } from "../src/agents/chat-identity.ts";
import { plannerConnection, setAgentTurn } from "../src/mcp/connection.ts";
import { inboxItem, inboxPage } from "../src/interfaces/agent-inbox.ts";

function workspace() {
  const owner = crypto.randomUUID();
  const planner = (env.USER_PLANNER as unknown as DurableObjectNamespace<UserPlanner>).getByName(
    owner,
  );
  const request = (path: string, method = "GET", body?: object) =>
    planner.fetch("https://test/api/" + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    });
  async function read<T>(path: string, method = "GET", body?: object) {
    const response = await request(path, method, body);
    expect(response.ok, method + " " + path + " returned " + response.status).toBe(true);
    return response.json<T>();
  }
  async function register(title: string) {
    const id = crypto.randomUUID();
    await read("chats/" + id, "PUT", { title });
    return id;
  }
  async function inChat<T>(
    id: string,
    run: (client: Client) => Promise<T>,
    submission: string = crypto.randomUUID(),
  ) {
    const address = id === "me" ? owner : sideConversation(owner, id);
    const config = plannerConnection(env.USER_PLANNER, owner, address);
    const client = new Client({ name: "workspace-test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(config.url), { fetch: config.fetch }),
    );
    setAgentTurn(address, { origin: "chat", submission });
    try {
      return await run(client);
    } finally {
      setAgentTurn(address, undefined);
      await client.close();
    }
  }
  return { owner, planner, request, read, register, inChat };
}

async function tool(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError, (result.content[0] as { text?: string })?.text).toBeFalsy();
  return JSON.parse((result.content[0] as { text: string }).text) as unknown;
}

it("lets a fresh side chat discover and reference an archived chat's proposal, then resolves the same durable record once", async () => {
  const w = workspace();
  const origin = await w.register("Physics planning");
  const task = await w.read<{ id: string; revision: number }>("tasks", "POST", {
    title: "Orbital mechanics",
  });
  const proposed = await w.inChat(origin, async (client) =>
    inboxItem.parse(
      await tool(client, "updateTask", {
        id: task.id,
        requestBody: { revision: task.revision, title: "Orbital mechanics exercises" },
      }),
    ),
  );
  expect(proposed).toMatchObject({ status: "pending", conversation: origin });
  await w.read("chats/" + origin, "PATCH", { archived: true });
  const fresh = await w.register("Exam checklist");

  // Neither side has a Flue transcript. All discovery and review data must come from the workspace.
  await w.read("agent/questions", "POST", { title: "Orbital mechanics", body: "Which session?" });
  await w.read("agent/changes", "POST", {
    id: crypto.randomUUID(),
    title: "Reading list",
    reason: "Unrelated proposal",
    steps: [
      {
        operation: "createTask",
        args: { requestBody: { id: crypto.randomUUID(), title: "Read" } },
      },
    ],
  });
  const scoped = "agent/inbox?chat=" + fresh + "&view=action";
  expect(inboxPage.parse(await w.read(scoped)).items).toEqual([]);
  await w.inChat(fresh, async (client) => {
    const result = inboxPage.parse(
      await tool(client, "listAgentInbox", {
        view: "action",
        kind: "proposal",
        q: "Orbital mechanics",
      }),
    );
    expect(result.items.map((i) => i.id)).toEqual([proposed.id]);
    const retrieved = inboxItem.parse(
      await tool(client, "readAgentInboxItem", { id: proposed.id }),
    );
    expect(retrieved.changes).toEqual(proposed.changes);
    const linked = inboxItem.parse(
      await tool(client, "linkWorkspaceItem", { id: "current", itemId: proposed.id }),
    );
    expect(linked.id).toBe(proposed.id);
    const crossChat = await client.callTool({
      name: "linkWorkspaceItem",
      arguments: { id: origin, itemId: proposed.id },
    });
    expect(crossChat.isError).toBe(true);
  });
  for (let retry = 0; retry < 2; retry++)
    expect((await w.request("chats/" + fresh + "/items/" + proposed.id, "PUT")).ok).toBe(true);
  expect(inboxPage.parse(await w.read(scoped)).items.map((i) => i.id)).toEqual([proposed.id]);
  const decide = () =>
    w.read("agent/inbox/" + proposed.id + "/decision", "POST", {
      version: proposed.version,
      decision: "approve",
    });
  const [first, retry] = await Promise.all([decide(), decide()]);
  for (const decision of [first, retry])
    expect(decision).toMatchObject({ id: proposed.id, status: "applied" });
  expect(await w.read("tasks/" + task.id)).toMatchObject({
    title: "Orbital mechanics exercises",
    revision: task.revision + 1,
  });
  expect(inboxPage.parse(await w.read(scoped)).items).toEqual([]);
  expect(
    inboxPage.parse(await w.read("agent/inbox?chat=" + origin + "&view=action")).items,
  ).toEqual([]);
  expect(inboxItem.parse(await w.read("agent/inbox/" + proposed.id))).toMatchObject({
    id: proposed.id,
    status: "applied",
  });
});

it("finds an unreferenced proposal by workspace ID and isolates activity and links per owner", async () => {
  const alice = workspace(),
    bob = workspace();
  const planned = inboxItem.parse(
    await alice.read("agent/changes", "POST", {
      id: crypto.randomUUID(),
      title: "Join writing workshop",
      reason: "Reserve time",
      steps: [
        {
          operation: "createTask",
          args: { requestBody: { id: crypto.randomUUID(), title: "Writing workshop" } },
        },
      ],
    }),
  );
  const a = await alice.register("Writing"),
    b = await bob.register("Writing");
  const search = { view: "action", kind: "proposal", q: "writing workshop" };
  const aliceResult = await alice.inChat(a, async (c) =>
    inboxPage.parse(await tool(c, "listAgentInbox", search)),
  );
  expect(aliceResult.items.map((item) => item.id)).toEqual([planned.id]);
  const bobResult = await bob.inChat(b, async (c) =>
    inboxPage.parse(await tool(c, "listAgentInbox", search)),
  );
  expect(bobResult.items).toEqual([]);
  expect((await bob.request("agent/inbox/" + planned.id)).status).toBe(404);
  expect((await bob.request("chats/" + b + "/items/" + planned.id, "PUT")).status).toBe(404);
  expect((await alice.request("chats/" + b + "/items/" + planned.id, "PUT")).status).toBe(404);
  type ActivityPage = {
    items: { id: string; chat: string; itemId?: string; at: string }[];
    nextCursor: string | null;
  };
  const activities = await alice.read<ActivityPage>("agents/activity");
  expect(activities.items).toEqual(
    expect.arrayContaining([expect.objectContaining({ chat: "me", itemId: planned.id })]),
  );
  expect(
    (await bob.read<ActivityPage>("agents/activity")).items.some(
      (item) => item.itemId === planned.id,
    ),
  ).toBe(false);
});

it("searches only the transcript sources granted to the current submission, in both directions", async () => {
  const w = workspace();
  const trip = await w.register("Trip budget");
  const study = await w.register("Study budget");
  const old = await w.register("Archived budget");
  await w.read("chats/" + old, "PATCH", { archived: true });
  const mainTurn = crypto.randomUUID(),
    sideTurn = crypto.randomUUID(),
    allTurn = crypto.randomUUID();
  await runInDurableObject(w.planner, (_, { storage }) => {
    for (const [chat, phrase] of [
      ["me", "Shared budget in Main"],
      [trip, "Trip budget in January"],
      [study, "Study budget in February"],
      [old, "Archived budget"],
    ]) {
      storage.sql.exec(
        "INSERT INTO agent_message(chat,generation,messageId,text,at) VALUES(?,?,?,?,?)",
        chat,
        "g1",
        "msg-" + chat,
        phrase,
        "2026-11-27T12:30:00Z",
      );
    }
    const workspace = new AgentsWorkspace(storage.sql);
    workspace.grant("me", mainTurn, [trip]);
    workspace.grant("me", allTurn, ["active-sides"]);
    workspace.grant(trip, sideTurn, ["me"]);
  });
  await w.inChat(
    "me",
    async (client) => {
      const results = contextMatches.parse(
        await tool(client, "searchConversationContext", { q: "budget" }),
      );
      expect(results).toMatchObject([{ chat: trip, messageId: "msg-" + trip, generation: "g1" }]);
      const outside = await client.callTool({
        name: "searchConversationContext",
        arguments: { q: "budget", chat: study },
      });
      expect(outside.isError).toBe(true);
    },
    mainTurn,
  );
  await w.inChat(
    "me",
    async (client) => {
      const results = contextMatches.parse(
        await tool(client, "searchConversationContext", { q: "budget" }),
      );
      expect(results.map((r) => r.chat).sort()).toEqual([study, trip].sort());
      const archived = await client.callTool({
        name: "searchConversationContext",
        arguments: { q: "budget", chat: old },
      });
      expect(archived.isError).toBe(true);
    },
    allTurn,
  );
  await w.inChat(
    trip,
    async (client) => {
      expect(
        contextMatches.parse(await tool(client, "searchConversationContext", { q: "budget" })),
      ).toMatchObject([{ chat: "me", excerpt: "Shared budget in Main" }]);
    },
    sideTurn,
  );
  await w.inChat(trip, async (client) => {
    expect(
      (
        await client.callTool({
          name: "searchConversationContext",
          arguments: { q: "budget", chat: "me" },
        })
      ).isError,
    ).toBe(true);
  });
});

it("records one milestone at both ends, rejects conflicting retries, and keeps activity pages stable", async () => {
  const w = workspace(),
    side = await w.register("Trip");
  const path = "chats/" + side + "/milestones";
  const report = {
    occurrence: "booking-final",
    title: "Accommodation selected",
    body: "The group selected a Waikiki apartment.",
  };
  const first = await w.read<{ id: string }>(path, "POST", report);
  expect(await w.read(path, "POST", report)).toEqual(first);
  expect((await w.request(path, "POST", { ...report, body: "Different outcome" })).status).toBe(
    409,
  );
  const list = (query: string) =>
    w.read<{
      items: { id: string; kind: string; chat: string; relatedChat: string }[];
      nextCursor: string | null;
    }>("agents/activity?" + query);
  expect((await list("chat=me")).items.filter((item) => item.kind === "milestone")).toMatchObject([
    { id: first.id, chat: "me", relatedChat: side },
  ]);
  expect(
    (await list("chat=" + side)).items.filter((item) => item.kind === "milestone"),
  ).toMatchObject([{ chat: side, relatedChat: "me" }]);
  const newest = await list("limit=1");
  expect(newest.nextCursor).toBeTruthy();
  await w.read(path, "POST", {
    ...report,
    occurrence: "directions-final",
    title: "Directions ready",
  });
  const older = await list("limit=30&cursor=" + encodeURIComponent(newest.nextCursor!));
  expect(older.items.map((item) => item.id)).not.toContain(newest.items[0].id);
  expect(older.items.filter((item) => item.kind === "milestone")).toHaveLength(1);
});

it("publishes a device preview globally and accepts only its originating tab's reviewed outcome", async () => {
  const w = workspace(),
    chat = await w.register("Workspace setup");
  const claim = crypto.randomUUID(),
    submissionId = crypto.randomUUID(),
    toolCallId = crypto.randomUUID();
  const changes = [{ field: "Week start", before: "Sunday", after: "Monday" }];
  const base = { claim, submissionId, toolCallId, label: "Start week on Monday" };
  const preview = { ...base, status: "preview" as const, changes };
  const receive = (input: Parameters<UserPlanner["receiveDevicePreview"]>[2]) =>
    w.planner.receiveDevicePreview(w.owner, chat, input);
  expect((await receive(preview)).status).toBe(409);
  const hash = await stableInboxKey([claim]);
  await runInDurableObject(w.planner, (_, { storage }) => {
    storage.sql.exec(
      "INSERT INTO agent_device_origin(chat,submission,claim) VALUES(?,?,?)",
      chat,
      submissionId,
      hash,
    );
  });
  expect((await receive({ ...preview, claim: crypto.randomUUID() })).status).toBe(403);
  const published = await receive(preview);
  expect(published.status).toBe(202);
  const { itemId } = await published.json<{ itemId: string }>();
  expect(await (await receive(preview)).json()).toMatchObject({ itemId });
  expect(
    (await receive({ ...preview, changes: [{ ...changes[0], after: "Tuesday" }] })).status,
  ).toBe(409);
  const itemPath = "agent/inbox/" + itemId;
  expect(await w.read("agent/inbox?view=action")).toMatchObject({
    needsAction: 1,
    items: [{ id: itemId, source: "device", status: "pending", conversation: chat, changes }],
  });
  expect(
    (await w.request(itemPath + "/decision", "POST", { version: 1, decision: "approve" })).status,
  ).toBe(403);
  expect((await receive({ ...base, status: "applied" })).status).toBe(409);
  expect((await receive({ ...base, status: "authorize", claim: crypto.randomUUID() })).status).toBe(
    403,
  );
  expect((await receive({ ...base, status: "authorize" })).status).toBe(202);
  expect(await w.read(itemPath)).toMatchObject({ id: itemId, status: "queued" });
  expect((await receive({ ...base, status: "applied", claim: crypto.randomUUID() })).status).toBe(
    403,
  );
  expect((await receive({ ...base, status: "applied" })).status).toBe(202);
  expect((await receive({ ...base, status: "applied" })).status).toBe(202);
  expect((await receive({ ...base, status: "rejected" })).status).toBe(409);
  expect(await w.read(itemPath)).toMatchObject({ id: itemId, status: "applied" });
  expect(await w.read("agent/inbox?view=action")).toMatchObject({ needsAction: 0, items: [] });
  const feed = await w.read<{ items: { itemId: string; body: string }[] }>("agents/activity");
  expect(feed.items.filter((e) => e.itemId === itemId && e.body === "applied")).toHaveLength(1);
});

it("keeps independent task comments and one review conversation across grouped proposal targets and revisions", async () => {
  const w = workspace();
  const a = await w.read<{id:string;revision:number}>("tasks","POST",{title:"Capstone"});
  const b = await w.read<{id:string;revision:number}>("tasks","POST",{title:"Ethics"});
  const register = (comment:object, id=crypto.randomUUID()) => w.read<{id:string;comment:object}>(
    "chats/"+id,"PUT",{title:"Notebook discussion",comment});
  const markers = () => w.read<{target:string;chatId:string|null;itemId:string|null}[]>(
    "notebook-comments","POST",{targets:[a.id,b.id]});
  const first = await register({kind:"task",taskId:a.id});
  const second = await register({kind:"task",taskId:a.id});
  expect(first.id).not.toBe(second.id);
  expect((await markers()).map(x=>x.chatId).sort()).toEqual([first.id,second.id].sort());
  await w.inChat(first.id,async client => {
    const list = await client.listTools();
    expect(list.tools.find(tool => tool.name === "runPluginAction")?.inputSchema.properties).not.toHaveProperty("id");
    expect(await tool(client,"readTaskDetails",{})).toMatchObject({task:{id:a.id}});
    const other = await client.callTool({name:"proposeChanges",arguments:{requestBody:{
      id:crypto.randomUUID(),title:"Change another task",reason:"Out of scope",
      steps:[{operation:"updateTask",args:{id:b.id,requestBody:{revision:b.revision,title:"Wrong task"}}}],
    }}});
    expect(other.isError).toBe(true);
  });
  const proposal = inboxItem.parse(await w.read("agent/changes","POST",{
    id:crypto.randomUUID(),title:"Plan both sessions",reason:"Update two titles",
    steps:[a,b].map(t=>({operation:"updateTask",args:{id:t.id,requestBody:{revision:t.revision,title:"Revised "+t.id}}})),
  }));
  expect((await markers()).filter(x=>x.itemId===proposal.id).map(x=>x.target).sort()).toEqual([a.id,b.id].sort());
  const anchor = {kind:"proposal",itemId:proposal.id};
  const [opened,alsoOpened] = await Promise.all([register(anchor),register(anchor)]);
  expect(alsoOpened.id).toBe(opened.id);
  expect((await w.read<{needsAction:number}>("agent/inbox-counts")).needsAction).toBe(1);
  await w.inChat(opened.id,async client => {
    const read = await tool(client,"readAgentInboxItem",{id:proposal.id});
    expect(read).toMatchObject({status:"pending"});
    const revised = await tool(client,"requestCommentRevision",{id:proposal.id,requestBody:{version:proposal.version,answer:"Only rename Capstone"}});
    expect(revised).toMatchObject({status:"revision-requested"});
    const address = sideConversation(w.owner,opened.id);
    setAgentTurn(address,{submission:"revision",replaces:proposal.id});
    const replacement = inboxItem.parse(await tool(client,"updateTask",{id:a.id,requestBody:{revision:a.revision,title:"Capstone 2"}}));
    expect(replacement).toMatchObject({status:"pending",replaces:proposal.id});
    expect((await register({kind:"proposal", itemId:replacement.id})).id).toBe(opened.id);
    expect((await markers()).filter(x=>x.itemId===replacement.id)).toMatchObject([{target:a.id,chatId:opened.id}]);
    for(let retry=0;retry<2;retry++) await w.read("agent/inbox/"+replacement.id+"/decision","POST",{version:replacement.version,decision:"approve"});
    expect(await w.read("tasks/"+a.id)).toMatchObject({title:"Capstone 2"});
    expect(await w.read("tasks/"+b.id)).toMatchObject({title:"Ethics"});
  });
});

it("lets task and proposal comments read their selected records and chats for one turn", async () => {
  const w = workspace();
  const anchor = await w.read<{id: string; revision: number}>("tasks", "POST", { title: "Anchor" });
  const day = "2026-12-14";
  const event = await w.read<{id: string}>("tasks", "POST", {
    title: "Demo deadline", kind: "event", schedule: { type: "day", date: day }, due: { type: "day", date: day },
  });
  const goal = await w.read<{id: string}>("planner-goals", "POST", { id: crypto.randomUUID(), title: "Finish demo" });
  const proposal = await w.read<{id: string}>("agent/changes", "POST", {
    id: crypto.randomUUID(), title: "Rename anchor", reason: "Test comment",
    steps: [{ operation: "updateTask", args: { id: anchor.id, requestBody: { revision: anchor.revision, title: "Revised" } } }],
  });
  for (const comment of [{ kind: "task", taskId: anchor.id }, { kind: "proposal", itemId: proposal.id }]) {
    const chat = await w.read<{id: string}>("chats/" + crypto.randomUUID(), "PUT", { title: "Comment", comment });
    const turn = crypto.randomUUID();
    await runInDurableObject(w.planner, (_, { storage }) => {
      new AgentsWorkspace(storage.sql).grant(chat.id, turn, ["me", "task/" + event.id, "day/" + day, "goal/" + goal.id]);
      storage.sql.exec("INSERT OR IGNORE INTO agent_message(chat,generation,messageId,text,at) VALUES('me','g1','demo','Demo outline','2026-12-01')");
    });
    await w.inChat(chat.id, async client => {
      expect(await tool(client, "readReferencedRecord", { kind: "task", id: event.id })).toMatchObject({ task: { title: "Demo deadline" } });
      expect(await tool(client, "readReferencedRecord", { kind: "day", id: day })).toMatchObject({ date: day, tasks: [{ id: event.id }] });
      expect(await tool(client, "readReferencedRecord", { kind: "goal", id: goal.id })).toMatchObject({ title: "Finish demo" });
      expect(await tool(client, "searchConversationContext", { chat: "me", q: "outline" })).toMatchObject([{ messageId: "demo" }]);
      expect((await client.callTool({name: "readReferencedRecord", arguments: {kind: "day", id: "2027-01-01"}})).isError).toBe(true);
      expect((await client.callTool({name: "updateTask", arguments: {id: event.id, requestBody: {revision: 1, title: "Outside anchor"}}})).isError).toBe(true);
    }, turn);
    await w.inChat(chat.id, async client => {
      expect((await client.callTool({name: "readReferencedRecord", arguments: {kind: "task", id: event.id}})).isError).toBe(true);
    });
  }
});

it("clears orphaned agent_flight rows on Flue 404 or incarnation change and caps failed deliveries", async () => {
  const w = workspace();
  await w.read("tasks");
  await runInDurableObject(w.planner, async (_, { storage }) => {
    const sql = storage.sql;
    const commit = async <T>(write: () => T) => storage.transactionSync(write);
    const agentWorkspace = new AgentsWorkspace(sql);
    const chat = "me";
    const receipt = JSON.stringify({
      submissionId: "sub-orphaned",
      uid: "u-1",
      acceptedAt: new Date().toISOString(),
    });
    const makeDelivery = (fetchHistory: () => Response) =>
      new WorkspaceDelivery(
        agentWorkspace,
        storage,
        commit,
        env as unknown as Env,
        undefined,
        async () => fetchHistory(),
      );

    storage.kv.put("agent:routing-owner", w.owner);
    sql.exec(
      "INSERT INTO agent_flight(chat,key,report,payload,receipt,due) VALUES(?,'k1',1,'{}',?,NULL)",
      chat,
      receipt,
    );
    sql.exec("INSERT OR REPLACE INTO agent_history_job(chat,due,attempts) VALUES(?,?,0)", chat, Date.now() - 1);

    // Flue 404 clears the orphaned reported flight instead of deadlocking the chat forever.
    await makeDelivery(() => new Response("not found", { status: 404 })).process();
    expect(sql.exec("SELECT count(*) n FROM agent_flight WHERE chat=?", chat).one().n).toBe(0);
    expect(sql.exec<{ due: number | null }>("SELECT due FROM agent_history_job WHERE chat=?", chat).one().due).toBeNull();

    // Incarnation change also clears orphaned reported flights from the previous incarnation.
    sql.exec(
      "INSERT INTO agent_flight(chat,key,report,payload,receipt,due) VALUES(?,'k2',1,'{}',?,NULL)",
      chat,
      receipt,
    );
    sql.exec("INSERT OR REPLACE INTO agent_history_job(chat,generation,due,attempts) VALUES(?,'old-gen',?,0)", chat, Date.now() - 1);
    await makeDelivery(() =>
      Response.json({ incarnation: "new-gen", messages: [], settlements: [], before: null }),
    ).process();
    expect(sql.exec("SELECT count(*) n FROM agent_flight WHERE chat=?", chat).one().n).toBe(0);

    // Non-transient delivery failures stop retrying after 12 attempts instead of spinning forever.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      sql.exec(
        "INSERT INTO agent_delivery(id,target,type,body,attributes,due,attempts) VALUES('d-cap',?,'note','hi','{}',?,11)",
        chat,
        Date.now() - 1,
      );
      await makeDelivery(() => new Response("bad gateway", { status: 502 })).process();
      expect(sql.exec<{ due: number | null; attempts: number }>("SELECT due, attempts FROM agent_delivery WHERE id='d-cap'").one()).toEqual({ due: null, attempts: 12 });
    } finally {
      warn.mockRestore();
    }

    // L1: AgentCalendarReceipts.prune drops 30d+ settled outcomes while preserving awaiting-provider and recent outcomes.
    const receipts = new AgentCalendarReceipts(storage.kv, () => {});
    const oldEntry = {
      receiptId: "r-old",
      taskId: "t1",
      account: "acc",
      remoteId: "rem-1",
      expected: null,
      detach: true,
    };
    const pendingEntry = {
      receiptId: "r-pending",
      taskId: "t2",
      account: "acc",
      remoteId: "rem-2",
      expected: null,
      detach: true,
    };
    receipts.remember(oldEntry);
    receipts.remember(pendingEntry);
    receipts.resolve("t1", "rem-1", "acc", { kind: "detach" }, false);
    expect(receipts.state("r-old")).toBe("applied");
    expect(receipts.prune(Date.now() + 31 * 86_400_000)).toBe(1);
    expect(receipts.state("r-old")).toBeNull();
    expect(receipts.state("r-pending")).toBe("awaiting-provider");

    // L5: requireMainMessage bounds history pagination to 25 pages even if cursors never terminate.
    let historyCalls = 0;
    const bounded = new WorkspaceDelivery(
      agentWorkspace,
      storage,
      commit,
      env as unknown as Env,
      undefined,
      async (_env, _owner, _chat, before) => {
        historyCalls++;
        return Response.json({
          incarnation: "inc-1",
          messages: [],
          before: "cursor-" + (before ? historyCalls : 1),
        });
      },
    );
    await expect(bounded.requireMainMessage("missing-msg", w.owner)).rejects.toThrow(/source/i);
    expect(historyCalls).toBe(25);
  });
});
