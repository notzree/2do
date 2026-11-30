import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import type { ConnectorEnv } from "../src/connectors/connection.ts";

const bindings = env as unknown as ConnectorEnv;
function plannerFixture() {
  const owner = "dev:" + crypto.randomUUID();
  const planner = bindings.USER_PLANNER.getByName(owner);
  async function save(path: string, body: object, method = "PUT") {
    const response = await planner.fetch("https://test/api/" + path, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    expect(response.ok, path + " " + text).toBe(true);
  }
  const alarm = () => runInDurableObject(planner, (_, ctx) => ctx.storage.getAlarm());
  return { owner, planner, save, alarm };
}

const workout = {
  id: "watch-run",
  activity: "running",
  start: "2026-11-27T21:00:00Z",
  minutes: 20,
  elapsedMinutes: 20,
  km: 3,
  running: true,
};

it("automatically classifies notebook captures after a wearable import with a later alarm already set", async () => {
  const { planner, save, alarm } = plannerFixture();
  const later = Date.now() + 600_000;
  await save("reminders/" + crypto.randomUUID(), {
    title: "Later",
    enabled: true,
    trigger: { kind: "at", at: new Date(later).toISOString() },
  });
  await save("task-plugins/fitness", { enabled: true });
  await planner.setWorkoutTracking("watch", 1);
  await planner.applyWorkoutPage(
    "watch",
    (await planner.fitnessImportEpoch())!,
    "scan",
    [workout],
    true,
    undefined,
    1,
  );
  expect(await alarm()).toBe(later);
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  await save("days/2026-11-27", {
    version: 1,
    revision: 0,
    doc: { type: "doc", content: ids.map((id) => ({ type: "taskRef", attrs: { id } })) },
    newTasks: ids.map((id, i) => ({ id, title: ["Study notes", "Buy bread"][i] })),
  });
  // Only workerd delivers the alarm. Reading the receipts cannot start a classifier.
  await expect
    .poll(
      () =>
        runInDurableObject(planner, (_, ctx) =>
          ctx.storage.sql
            .exec("SELECT taskId FROM task_classification_result ORDER BY taskId")
            .toArray()
            .map((row) => row.taskId),
        ),
      { timeout: 6000 },
    )
    .toEqual([...ids].sort());
  expect(await alarm()).toBe(later);
});

it.each([false, true])(
  "reschedules the planner on workout match and disconnect (later reminder present: %s)",
  async (withLaterReminder) => {
    const { planner, save, alarm } = plannerFixture();
    const taskId = crypto.randomUUID();
    await save(
      "tasks",
      { id: taskId, title: "Go for a run", schedule: { type: "day", date: "2026-11-27" } },
      "POST",
    );
    await save("task-plugins/fitness", { enabled: true });
    await planner.setWorkoutTracking("watch", 1);
    const due = Date.now() + 600_000;
    const later = due + 600_000;
    if (withLaterReminder)
      await save("reminders/" + crypto.randomUUID(), {
        title: "Later",
        enabled: true,
        trigger: { kind: "at", at: new Date(later).toISOString() },
      });
    const rule = crypto.randomUUID();
    await save("reminders/" + rule, {
      taskId,
      title: "Exercise",
      enabled: true,
      trigger: { kind: "at", at: new Date(due).toISOString() },
    });
    expect(await alarm()).toBe(due);
    await planner.applyWorkoutPage(
      "watch",
      (await planner.fitnessImportEpoch())!,
      "scan",
      [workout],
      true,
      undefined,
      1,
    );
    expect(await alarm()).toBe(withLaterReminder ? later : null);
    await planner.clearWearableWorkouts("watch");
    expect(
      await runInDurableObject(
        planner,
        (_, ctx) =>
          ctx.storage.sql.exec("SELECT due FROM reminder_slot WHERE ruleId=?", rule).one().due,
      ),
    ).toBe(due);
    expect(await alarm()).toBe(due);
  },
);

it("queues waiting Gmail attention for Main when a verified MCP conversation supplies the first owner", async () => {
  const { owner, planner, alarm } = plannerFixture();
  const since = Date.now() - 10_000;
  await planner.setMailConsent(since);
  await planner.receiveMail({
    id: "mail",
    thread: "thread",
    since,
    source: "fixture",
    receivedAt: Date.now(),
    decision: {
      mode: "now",
      summary: "A deadline",
      evidence: "Tomorrow",
      actions: [],
      needsBody: false,
    },
  });
  expect(await alarm()).toBeNull();
  const response = await planner.fetch("https://test/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-2do-agent-chat": encodeURIComponent(owner),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    }),
  });
  expect(response.status).toBe(200);
  await response.text();
  await expect
    .poll(
      () =>
        runInDurableObject(
          planner,
          (_, ctx) =>
            ctx.storage.sql
              .exec("SELECT count(*) AS n FROM agent_delivery WHERE type='gmail_attention'")
              .one().n,
        ),
      { timeout: 6000 },
    )
    .toBe(1);
});

it("arms a delivery lease before dispatch and replaces it with the busy Main retry", async () => {
  const { owner, planner } = plannerFixture();
  await runInDurableObject(planner, async (obj, ctx) => {
    const sql = ctx.storage.sql;
    ctx.storage.kv.put("agent:routing-owner", owner);
    sql.exec("INSERT INTO agent_flight(chat,key,report,payload) VALUES('me','busy',0,'{}')");
    sql.exec(
      "INSERT INTO agent_delivery(id,target,type,body,attributes,due) VALUES('notice','me','gmail_attention','Sample','{}',?)",
      Date.now(),
    );
    const service = obj["workspaceDelivery"];
    const admit = service.admit.bind(service);
    let lease: number | null = null;
    service.admit = async (...args) => {
      lease = await ctx.storage.getAlarm();
      await obj.setCalendarExportEnabled("fixture", true);
      return admit(...args);
    };
    const before = Date.now();
    try {
      await service.process();
    } finally {
      service.admit = admit;
    }
    expect(lease).toBeGreaterThanOrEqual(before + 60_000);
    const row = sql
      .exec<{ due: number; attempts: number }>(
        "SELECT due,attempts FROM agent_delivery WHERE id='notice'",
      )
      .one();
    expect(row.attempts).toBe(1);
    expect(row.due).toBeGreaterThanOrEqual(before + 2000);
    expect(row.due).toBeLessThan(lease!);
    expect(await ctx.storage.getAlarm()).toBe(row.due);
  });
});

it("re-arms the only future reminder when an early planner alarm has nothing to process", async () => {
  const { planner, save, alarm } = plannerFixture();
  const due = Date.now() + 600_000;
  await save("reminders/" + crypto.randomUUID(), {
    title: "Later",
    enabled: true,
    trigger: { kind: "at", at: new Date(due).toISOString() },
  });
  await runInDurableObject(planner, (_, ctx) => ctx.storage.setAlarm(due - 300_000));
  expect(await runDurableObjectAlarm(planner)).toBe(true);
  expect(await alarm()).toBe(due);
});

it("wakes a reviewed Calendar deletion after an interrupted handoff and respects provider backoff", async () => {
  const { planner } = plannerFixture();
  const connection = bindings.GOOGLE_CONNECTION.getByName("google-calendar/" + planner.id);
  const id = crypto.randomUUID();
  const retryAt = Date.now() + 60_000;
  await runInDurableObject(planner, (_, ctx) =>
    ctx.storage.kv.put("agent-calendar:outcome:" + id, "awaiting-provider"),
  );
  await runInDurableObject(connection, async (_, ctx) => {
    ctx.storage.kv.put("grant", {
      kind: "google-calendar",
      sub: "s",
      email: "owner@example.test",
      generation: "g",
      planner: planner.id.toString(),
      options: { importEvents: false, exportEvents: true },
      retryAt,
    });
    await ctx.storage.setAlarm(retryAt + 300_000);
  });
  const command = {
    kind: "google-calendar",
    generation: "g",
    account: "owner@example.test",
    action: { op: "deletePublishedEvent", taskId: crypto.randomUUID(), revision: 1 },
  } as const;
  const state = () =>
    runInDurableObject(connection, async (_, ctx) => ({
      alarm: await ctx.storage.getAlarm(),
      wake: ctx.storage.kv.get("wake"),
    }));
  expect(await connection.executeReviewed(command, id)).toBe("awaiting-provider");
  const first = await state();
  expect(first).toEqual({ alarm: retryAt, wake: expect.any(String) });
  await connection.executeReviewed(command, id);
  expect(await state()).toEqual(first);
});

it("keeps scheduling failed disconnect cleanup until success clears the marker and alarm", async () => {
  const connection = bindings.GOOGLE_CONNECTION.getByName(crypto.randomUUID());
  await runInDurableObject(connection, async (obj, ctx) => {
    ctx.storage.kv.put("closing", true);
    const finish = obj["finishDisconnect"].bind(obj);
    obj["finishDisconnect"] = async () => {
      throw new Error("Cleanup unavailable");
    };
    try {
      for (const delay of [60_000, 120_000]) {
        const before = Date.now();
        await obj.alarm();
        expect(await ctx.storage.getAlarm()).toBeGreaterThanOrEqual(before + delay);
        expect(ctx.storage.kv.get("closing")).toBe(true);
      }
    } finally {
      obj["finishDisconnect"] = finish;
    }
    await obj.alarm();
    expect(ctx.storage.kv.get("closing")).toBeUndefined();
    expect(await ctx.storage.getAlarm()).toBeNull();
  });
});
