import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { plannerConnection } from "../src/mcp/connection.ts";
import type { InboxItem } from "../src/interfaces/agent-inbox.ts";
import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import app from "../src/app.ts";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { frame, packet } from "../src/interfaces/shared-day.ts";
import { projection, syncProjection } from "../src/core/shared-day-document.ts";

const day = "2026-11-29";
const words = (text: string) => ({
  type: "paragraph" as const,
  content: [{ type: "text" as const, text }],
});
function fixture() {
  const identity = crypto.randomUUID(),
    stub = env.USER_PLANNER.getByName(identity),
    owner = stub.id.toString();
  const guest = env.USER_PLANNER.idFromName(crypto.randomUUID()).toString();
  function request(action: string, method = "GET", body?: unknown, viewer = owner, date = day) {
    return stub.fetch("https://test/api/shared-days/" + owner + "/" + date + "/" + action, {
      method,
      headers: {
        "X-2do-Room-Viewer": viewer,
        "Content-Type": "application/json",
        ...(action === "socket" && { Upgrade: "websocket" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }
  function planner(path: string, method = "GET", body?: unknown) {
    return stub.fetch("https://test/api/" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }
  return { request, planner, guest, owner, identity, stub };
}

async function peer(response: Response, doc = new Y.Doc()) {
  expect(response.status).toBe(101);
  const ws = response.webSocket!;
  ws.binaryType = "arraybuffer";
  let notify: (() => void) | undefined;
  let acknowledgments = 0;
  const referenceHints: ArrayBuffer[] = [];
  const ack = () =>
    new Promise<void>((resolve) => {
      if (acknowledgments) {
        acknowledgments--;
        resolve();
      } else notify = resolve;
    });
  ws.addEventListener("message", (event) => {
    const data = event.data as ArrayBuffer;
    const kind = new Uint8Array(data)[0],
      bytes = new Uint8Array(data, 1);
    if (kind === frame.references) referenceHints.push(data);
    if (kind === frame.update) Y.applyUpdate(doc, bytes);
    if (kind === frame.vector) ws.send(packet(frame.update, Y.encodeStateAsUpdate(doc, bytes)));
    if (kind === frame.ack) {
      if (notify) {
        const fn = notify;
        notify = undefined;
        fn();
      } else acknowledgments++;
    }
  });
  ws.accept();
  ws.send(packet(frame.vector, Y.encodeStateVector(doc)));
  await ack();
  return {
    ws,
    doc,
    referenceHints,
    async edit(update: () => void) {
      const vector = Y.encodeStateVector(doc);
      update();
      ws.send(packet(frame.update, Y.encodeStateAsUpdate(doc, vector)));
      await ack();
    },
  };
}
function text(doc: Y.Doc, index: number) {
  const block = doc.getXmlFragment("default").get(index) as Y.XmlElement;
  return block.get(0) as Y.XmlText;
}

it("merges two editors, an anchored agent change and offline replay into the same notebook day", async () => {
  const { request, planner, guest } = fixture();
  const path = "days/" + day;
  expect(
    (
      await planner(path, "PUT", {
        version: 1,
        revision: 0,
        doc: { type: "doc", content: [words("Alice"), words("Bob"), words("Agent")] },
        newTasks: [],
      })
    ).ok,
  ).toBe(true);
  expect((await request("open", "POST")).ok).toBe(true);
  const { token } = await (await request("invite", "POST")).json<{ token: string }>();
  expect((await request("join", "POST", { token }, guest)).ok).toBe(true);
  const a = await peer(await request("socket"));
  const b = await peer(await request("socket", "GET", undefined, guest));
  const anchors = await (await planner(path + "/paragraphs")).json<{ anchor: string }[]>();
  b.ws.close();
  text(b.doc, 1).insert(3, " offline");
  await a.edit(() => text(a.doc, 0).insert(5, " online"));
  const edit = { anchor: anchors[2].anchor, expectedText: "Agent", text: "Agent edited" };
  expect((await planner(path + "/paragraphs", "PATCH", edit)).status).toBe(204);
  const rejoined = await peer(await request("socket", "GET", undefined, guest), b.doc);
  expect(projection(rejoined.doc).content).toEqual([
    words("Alice online"),
    words("Bob offline"),
    words("Agent edited"),
  ]);
  const page = await (await planner(path)).json<{ doc: unknown }>();
  expect(page.doc).toEqual(projection(rejoined.doc));
  expect((await planner(path + "/paragraphs", "PATCH", { ...edit, text: "Stale" })).status).toBe(
    409,
  );
  a.ws.close();
  rejoined.ws.close();
});
it("scopes invitation, revocation and task replay to one day and one owner", async () => {
  const { guest, request, planner } = fixture();
  expect((await request("session", "GET", undefined, guest)).status).toBe(403);
  await request("open", "POST");
  const { token } = await (await request("invite", "POST")).json<{ token: string }>();
  expect((await request("join", "POST", { token }, guest)).status).toBe(200);
  expect((await request("invite", "POST", undefined, guest)).status).toBe(404);
  const task = { id: crypto.randomUUID(), title: "Together" };
  for (let n = 0; n < 2; n++) expect((await request("task", "POST", task, guest)).ok).toBe(true);
  const page = await (await planner("days/" + day)).json<{ doc: { content: unknown[] } }>();
  expect(page.doc.content.filter((n) => (n as { type: string }).type === "taskRef")).toEqual([
    { type: "taskRef", attrs: { id: task.id } },
  ]);
  expect((await request("references", "GET", undefined, guest)).status).toBe(200);
  const joined = await peer(await request("socket", "GET", undefined, guest));
  const closed = new Promise<number>((resolve) =>
    joined.ws.addEventListener("close", (e) => resolve(e.code), { once: true }),
  );
  await request("invite", "DELETE");
  expect(await closed).toBe(1008);
  expect((await request("join", "POST", { token }, guest)).status).toBe(403);
  expect((await request("socket", "GET", undefined, guest)).status).toBe(403);
  expect((await request("references", "GET", undefined, guest)).status).toBe(403);
});
it("rejects importing unrelated private references over the shared socket", async () => {
  const { request, planner } = fixture();
  await request("open", "POST");
  const client = await peer(await request("socket"));
  const vector = Y.encodeStateVector(client.doc);
  syncProjection(client.doc, {
    type: "doc",
    content: [{ type: "taskRef", attrs: { id: crypto.randomUUID() } }],
  });
  const closed = new Promise<number>((resolve) =>
    client.ws.addEventListener("close", (e) => resolve(e.code), { once: true }),
  );
  client.ws.send(packet(frame.update, Y.encodeStateAsUpdate(client.doc, vector)));
  expect(await closed).toBe(1008);
  expect(await (await planner("days/" + day)).json()).toMatchObject({ revision: 0 });
});

it("reviews only the agent's target paragraph while a human edits elsewhere", async () => {
  const { request, planner, identity } = fixture();
  const path = "days/" + day;
  await planner(path, "PUT", {
    version: 1,
    revision: 0,
    doc: { type: "doc", content: [words("Human"), words("Original")] },
    newTasks: [],
  });
  await request("open", "POST");
  const config = plannerConnection(env.USER_PLANNER, identity, identity);
  const agent = new Client({ name: "notebook-agent", version: "1" });
  await agent.connect(
    new StreamableHTTPClientTransport(new URL(config.url), { fetch: config.fetch }),
  );
  try {
    const tools = async (name: string, args: Record<string, unknown>) => {
      const response = await agent.callTool({ name, arguments: args });
      expect(response.isError).toBeFalsy();
      return JSON.parse((response.content[0] as { text: string }).text);
    };
    const blocks = await tools("readDayParagraphs", { date: day });
    const proposal: InboxItem = await tools("editDayParagraph", {
      date: day,
      requestBody: { anchor: blocks[1].anchor, expectedText: "Original", text: "Approved" },
    });
    expect(proposal.status).toBe("pending");
    expect(proposal.changes).toEqual([
      {
        field: "day_page " + day + " · paragraph " + blocks[1].anchor,
        before: "Original",
        after: "Approved",
      },
    ]);
    expect(
      (
        await planner(path + "/paragraphs", "PATCH", {
          anchor: blocks[0].anchor,
          expectedText: "Human",
          text: "Human typed",
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await planner("agent/inbox/" + proposal.id + "/decision", "POST", {
          version: proposal.version,
          decision: "approve",
        })
      ).status,
    ).toBe(200);
    expect(await (await planner(path)).json()).toMatchObject({
      doc: { content: [words("Human typed"), words("Approved")] },
    });
  } finally {
    await agent.close();
  }
});

it("retains anchors, socket attachments and compacted edits through object eviction", async () => {
  const { request, planner, stub } = fixture();
  const path = "days/" + day;
  await (
    await planner(path, "PUT", {
      version: 1,
      revision: 0,
      doc: { type: "doc", content: [words("Text")] },
      newTasks: [],
    })
  ).text();
  await (await request("open", "POST")).text();
  const client = await peer(await request("socket"));
  const before = await (await planner(path + "/paragraphs")).json<{ anchor: string }[]>();
  for (let n = 0; n < 34; n++)
    await client.edit(() => {
      const line = text(client.doc, 0);
      line.insert(line.length, "x");
    });
  await evictDurableObject(stub);
  await client.edit(() => text(client.doc, 0).insert(0, "After "));
  const after = await (
    await planner(path + "/paragraphs")
  ).json<{ anchor: string; text: string }[]>();
  expect(after[0]).toMatchObject({ anchor: before[0].anchor, text: "After Text" + "x".repeat(34) });
  client.ws.close();
});
it("derives the viewer from login and enforces origin and account preconditions at the gateway", async () => {
  const { request, owner } = fixture();
  await request("open", "POST");
  const local = {
    ...env,
    APP_ENV: "development",
    PLANNER_HOSTNAME: "",
    GOOGLE_CONNECTOR_ORIGIN: "http://localhost",
  };
  async function fetch(action: string, method: string, headers: Record<string, string> = {}) {
    return app.fetch(
      new Request("http://localhost/api/shared-days/" + owner + "/" + day + "/" + action, {
        method,
        headers,
      }),
      local,
    );
  }
  expect((await fetch("session", "GET", { "X-2do-Room-Viewer": owner })).status).toBe(403);
  expect(
    (await fetch("socket", "GET", { Origin: "https://elsewhere.example", Upgrade: "websocket" }))
      .status,
  ).toBe(403);
  expect(
    (await fetch("invite", "POST", { Origin: "http://localhost", "X-Planner-Scope": owner }))
      .status,
  ).toBe(412);
});

it("returns 404 for a missing room and opens it on the same warm object after a failed read", async () => {
  const { request, planner, guest } = fixture();
  expect((await planner("days/" + day + "/paragraphs")).status).toBe(404);
  expect((await request("session")).status).toBe(404);
  expect((await request("socket")).status).toBe(404);
  expect((await request("session", "GET", undefined, guest)).status).toBe(403);
  expect((await request("open", "POST")).status).toBe(200);
  expect((await request("session")).status).toBe(200);
  expect((await planner("days/" + day + "/paragraphs")).status).toBe(200);
});

it("round-trips formatted notebook text through HTTP, live edits and reconnect", async () => {
  const { request, planner } = fixture();
  const path = "days/" + day;
  const marked = ["strong", "em", "underline"].map((type, i) => ({
    type: "text",
    text: "ABC".at(i)!,
    marks: [{ type }],
  }));
  expect(
    (
      await planner(path, "PUT", {
        version: 1,
        revision: 0,
        newTasks: [],
        doc: { type: "doc", content: [{ type: "paragraph", content: marked }] },
      })
    ).ok,
  ).toBe(true);
  expect((await request("open", "POST")).ok).toBe(true);
  const blocks = await (
    await planner(path + "/paragraphs")
  ).json<{ anchor: string; text: string }[]>();
  expect(blocks[0].text).toBe("ABC");
  const client = await peer(await request("socket"));
  await client.edit(() => text(client.doc, 0).format(1, 1, { strong: {} }));
  const saved = await (
    await planner(path)
  ).json<{ doc: { content: { content: { text: string; marks: { type: string }[] }[] }[] } }>();
  expect(saved.doc.content[0].content[1].marks).toEqual(
    expect.arrayContaining([{ type: "em" }, { type: "strong" }]),
  );
  expect(saved.doc.content[0].content[1].marks).toHaveLength(2);
  const next = await peer(await request("socket"));
  expect(projection(next.doc)).toEqual(saved.doc);
  client.ws.close();
  next.ws.close();
});

it("upgrades legacy shared tables with existing rooms and invitations across cold starts", async () => {
  const { stub, request, guest } = fixture();
  await (await request("open", "POST")).text();
  const { token } = await (await request("invite", "POST")).json<{ token: string }>();
  await runInDurableObject(stub, (_, ctx) => {
    // A previous deployment created the base room tables without label invalidation.
    for (const t of ["task", "planner_goal"])
      ctx.storage.sql.exec("DROP TRIGGER shared_day_title_" + t);
    ctx.storage.sql.exec("DROP TABLE shared_day_label_change");
  });
  await evictDurableObject(stub);
  expect((await request("join", "POST", { token }, guest)).ok).toBe(true);
  const guestSession = await request("session", "GET", undefined, guest);
  expect(await guestSession.json()).toMatchObject({ owner: false });
  await runInDurableObject(stub, (_, ctx) => {
    expect(
      ctx.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE name LIKE 'shared_day_title_%'")
        .toArray(),
    ).toHaveLength(2);
  });
});

it("sends committed task, graph and goal title invalidations only to rooms that contain the reference", async () => {
  const { request, planner, owner } = fixture(),
    otherDate = "2026-11-30";
  const task = await (
    await planner("tasks", "POST", { title: "First title" })
  ).json<{ id: string; revision: number }>();
  const graph = await (
    await planner("tasks", "POST", { title: "Graph title" })
  ).json<{ id: string; revision: number }>();
  const unrelated = await (
    await planner("tasks", "POST", { title: "Private" })
  ).json<{ id: string; revision: number }>();
  const goal = await (
    await planner("planner-goals", "POST", { id: crypto.randomUUID(), title: "Original goal" })
  ).json<{ id: string; revision: string }>();
  const content = [
    { type: "taskRef", attrs: { id: task.id } },
    { type: "graphRef", attrs: { id: graph.id } },
    { type: "goalRef", attrs: { id: goal.id } },
  ];
  expect(
    (
      await planner("days/" + day, "PUT", {
        version: 1,
        revision: 0,
        newTasks: [],
        doc: { type: "doc", content },
      })
    ).ok,
  ).toBe(true);
  await request("open", "POST");
  await request("open", "POST", undefined, owner, otherDate);
  const a = await peer(await request("socket")),
    b = await peer(await request("socket", "GET", undefined, owner, otherDate));
  async function barrier(count: number) {
    // ACK is sent after the room drains committed notifications.
    await Promise.all([a.edit(() => {}), b.edit(() => {})]);
    expect(a.referenceHints).toHaveLength(count);
    expect(a.referenceHints.every((buffer) => buffer.byteLength === 1)).toBe(true);
    expect(b.referenceHints).toHaveLength(0);
  }
  expect(
    (
      await planner("tasks/" + unrelated.id, "PATCH", {
        revision: unrelated.revision,
        title: "Private again",
      })
    ).status,
  ).toBe(200);
  await barrier(0);
  expect(
    (await planner("tasks/" + task.id, "PATCH", { revision: task.revision, title: "Renamed" }))
      .status,
  ).toBe(200);
  await barrier(1);
  // The agent preview rolls back. Only the eventual approved rename invalidates labels.
  const proposed = await planner("agent/changes", "POST", {
    id: crypto.randomUUID(),
    title: "Rename graph",
    reason: "Test shared references",
    steps: [
      {
        operation: "updateTask",
        args: { id: graph.id, requestBody: { revision: graph.revision, title: "Renamed graph" } },
      },
    ],
  });
  const proposal = await proposed.json<InboxItem>();
  expect(proposal.status).toBe("pending");
  await barrier(1);
  expect(
    (
      await planner("agent/inbox/" + proposal.id + "/decision", "POST", {
        decision: "approve",
        version: proposal.version,
      })
    ).status,
  ).toBe(200);
  await barrier(2);
  expect(
    (
      await planner("planner-goals/" + goal.id, "PATCH", {
        revision: goal.revision,
        change: { action: "edit", title: "Renamed goal", targetDate: null, nextCheckIn: null },
      })
    ).status,
  ).toBe(200);
  await barrier(3);
  expect(await (await request("references")).json()).toEqual({
    [task.id]: "Renamed",
    [graph.id]: "Renamed graph",
    [goal.id]: "Renamed goal",
  });
  a.ws.close();
  b.ws.close();
});

it("keeps Unicode intact when updating an agent paragraph with differently marked text", async () => {
  const { request, planner } = fixture();
  const path = "days/" + day;
  const start = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "😀", marks: [{ type: "strong" }] }] },
    ],
  };
  expect(
    (await planner(path, "PUT", { version: 1, revision: 0, newTasks: [], doc: start })).ok,
  ).toBe(true);
  await request("open", "POST");
  const [p] = await (await planner(path + "/paragraphs")).json<{ anchor: string }[]>();
  expect(
    (
      await planner(path + "/paragraphs", "PATCH", {
        anchor: p.anchor,
        expectedText: "😀",
        text: "😁",
      })
    ).status,
  ).toBe(204);
  const client = await peer(await request("socket"));
  const block = projection(client.doc).content[0];
  expect("content" in block && block.content?.map((run) => run.text).join("")).toBe("😁");
  client.ws.close();
});

it("closes expired shared-day sockets with recoverable code 4401 instead of fatal 1008", async () => {
  const { request, owner, stub } = fixture();
  expect((await request("open", "POST")).ok).toBe(true);
  const res = await stub.fetch("https://test/api/shared-days/" + owner + "/" + day + "/socket", {
    headers: {
      "X-2do-Room-Viewer": owner,
      "X-2do-Room-Expires": String(Date.now() - 1000),
      Upgrade: "websocket",
    },
  });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();
  const closed = new Promise<number>((resolve) => {
    ws.addEventListener("close", (event) => resolve(event.code));
  });
  ws.send(packet(frame.vector, Y.encodeStateVector(new Y.Doc())));
  expect(await closed).toBe(4401);
});

it("blocks cross-tenant shared-day DO spraying at the gateway and rebases addTask over concurrent edits (M3, M9)", async () => {
  const { request, planner, owner } = fixture();
  expect((await request("open", "POST")).ok).toBe(true);
  const local = {
    ...env,
    APP_ENV: "development",
    PLANNER_HOSTNAME: "",
    GOOGLE_CONNECTOR_ORIGIN: "http://localhost",
    WORKOS_COOKIE_PASSWORD: "test-shared-day-signing-secret-32-bytes",
  };
  const randomTarget = env.USER_PLANNER.idFromName("victim-" + crypto.randomUUID()).toString();
  const gw = (target: string, action: string, method = "GET", body?: unknown) =>
    app.fetch(
      new Request("http://localhost/api/shared-days/" + target + "/" + day + "/" + action, {
        method,
        headers: {
          Origin: "http://localhost",
          ...(body !== undefined && { "Content-Type": "application/json" }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
      local,
    );
  // M3: Unjoined guest cannot open, read session, or join with an unsigned/invalid token on arbitrary DO IDs.
  expect((await gw(randomTarget, "open", "POST")).status).toBe(403);
  expect((await gw(randomTarget, "session", "GET")).status).toBe(403);
  expect((await gw(randomTarget, "join", "POST", { token: crypto.randomUUID() })).status).toBe(403);

  // M9: Concurrent peer edit during addTask rebases onto the latest document instead of failing 409.
  const client = await peer(await request("socket"));
  const peerEdit = client.edit(() => {
    const p = new Y.XmlElement("paragraph");
    p.insert(0, [new Y.XmlText("Live peer note")]);
    client.doc.getXmlFragment("default").insert(0, [p]);
  });
  const addedId = crypto.randomUUID();
  const [taskRes] = await Promise.all([
    request("task", "POST", { id: addedId, title: "Shared follow-up" }, owner),
    peerEdit,
  ]);
  expect(taskRes.status).toBe(200);
  const saved = await (await planner("days/" + day)).json<{ doc: { content: unknown[] } }>();
  expect(JSON.stringify(saved.doc)).toContain("Live peer note");
  expect(JSON.stringify(saved.doc)).toContain(addedId);
  client.ws.close();
});
