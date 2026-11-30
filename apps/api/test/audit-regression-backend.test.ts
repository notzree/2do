import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { GoogleConnection, type ConnectorEnv } from "../src/connectors/connection.ts";
import * as auth from "../src/connectors/auth.ts";
import * as healthApi from "../src/connectors/google-health.ts";
import { sleepScope } from "../src/connectors/recovery.ts";
import type { MailArrival } from "../src/core/mail-attention.ts";
import { PlannerReminders } from "../src/core/reminders.ts";

const bindings = env as unknown as ConnectorEnv;
const directions = { importEvents: false, exportEvents: false };
afterEach(() => vi.restoreAllMocks());

function fixture() {
  const owner = crypto.randomUUID(),
    planner = bindings.USER_PLANNER.getByName(owner);
  async function api(path: string, method = "GET", data?: object) {
    const res = await planner.fetch("https://planner.test/api/" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const body = await res.text();
    expect(res.ok, body).toBe(true);
    return body ? JSON.parse(body) : null;
  }
  return { owner, planner, api };
}

it("withdraws an already-deleted Gmail task as a notification, including on replay", async () => {
  const { owner, planner, api } = fixture();
  await planner.rememberConnectorOwner(owner);
  const since = Date.now() - 1000;
  await planner.setMailConsent(since);
  const mail: MailArrival = {
    id: "first",
    thread: "slides",
    since,
    receivedAt: since + 1,
    source: "https://mail.google.com/mail/#all/example",
    decision: {
      mode: "now",
      summary: "Slides due",
      evidence: "Synthetic mail",
      needsBody: false,
      actions: [{ title: "Send slides", due: null, prior: null, withdraw: false }],
    },
  };
  await planner.receiveMail(mail);
  const [original] = (await api("agent/inbox?view=action")).items;
  await api("agent/inbox/" + original.id + "/decision", "POST", {
    version: original.version,
    decision: "approve",
  });
  const [task] = (await api("tasks")).tasks;
  await api("tasks/" + task.id, "DELETE");
  const withdrawal = {
    ...mail,
    id: "withdraw",
    receivedAt: since + 2,
    decision: {
      ...mail.decision,
      actions: [{ title: "Slides canceled", due: null, prior: original.id, withdraw: true }],
    },
  };
  await planner.receiveMail(withdrawal);
  await planner.receiveMail(withdrawal);
  expect((await api("agent/inbox?view=action")).items).toHaveLength(0);
  expect((await api("tasks")).tasks).toHaveLength(0);
  const notices = (await api("agent/inbox?view=updates")).items.filter(
    (row: { title: string }) => row.title === "Slides canceled",
  );
  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({ kind: "notification", status: "published" });
});

it("rejects a revision request once a pending proposal expires, before the expiry alarm", async () => {
  const { owner, planner, api } = fixture();
  const { id, revision } = await api("tasks", "POST", { title: "Original" });
  const proposal = await api("agent/changes", "POST", {
    id: crypto.randomUUID(),
    title: "Rename",
    reason: "Test",
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    steps: [{ operation: "updateTask", args: { id, requestBody: { revision, title: "Updated" } } }],
  });
  await runInDurableObject(planner, (_, state) => {
    state.storage.sql.exec(
      "UPDATE agent_inbox SET document=json_set(document,'$.expiresAt',?,'$.conversation',?) WHERE id=?",
      new Date(Date.now() - 1000).toISOString(),
      owner,
      proposal.id,
    );
  });
  const result = await planner.fetch(
    "https://planner.test/api/agent/inbox/" + proposal.id + "/decision",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: proposal.version, decision: "revise", answer: "Shorter" }),
    },
  );
  expect(result.status).toBe(409);
  expect(await result.json()).toMatchObject({ error: "This item expired." });
  expect(await api("agent/inbox/" + proposal.id)).toMatchObject({ status: "pending" });
});

function oauthGrant(scopes: string[]) {
  vi.spyOn(auth, "oauth").mockReturnValue({
    getToken: async () => ({
      tokens: { refresh_token: "synthetic", id_token: "synthetic", scope: scopes.join(" ") },
    }),
    setCredentials() {},
  } as never);
  vi.spyOn(auth, "verifiedGoogleIdentity").mockResolvedValue({
    sub: "test-account",
    email: "fitness@example.test",
  });
}
function storeConsent(storage: DurableObjectStorage, planner: string, recovery: boolean) {
  storage.kv.put("pending", {
    kind: "google-health",
    state: "grant",
    expires: Date.now() + 60_000,
    planner,
    options: directions,
    health: { recovery, chatRecovery: recovery, trackWorkouts: true },
  });
}

it("keeps sleep-only consent usable while disabling ungranted workout tracking, including on existing grants", async () => {
  const { planner } = fixture();
  const connection = bindings.GOOGLE_CONNECTION.getByName(crypto.randomUUID());
  await runInDurableObject(connection, async (_, ctx) => {
    oauthGrant([sleepScope]);
    const actor = new GoogleConnection(ctx, bindings);
    storeConsent(ctx.storage, planner.id.toString(), true);
    expect(await actor.complete("grant", "fixture")).toBeNull();
    const expected = { recovery: true, chatRecovery: true, trackWorkouts: false };
    expect(actor.status("google-health").health).toEqual(expected);
    // An older release could have stored the requested options and an invalid tracking epoch.
    const g = ctx.storage.kv.get<Record<string, unknown>>("grant")!;
    ctx.storage.kv.put("grant", {
      ...g,
      health: { ...expected, trackWorkouts: true },
      trackSince: 1,
    });
    expect(actor.status("google-health").health).toEqual(expected);
    expect(await actor.backfillWorkouts("2027-01-01", "2027-01-02")).toBeNull();
    expect(await actor.setHealthOptions({ ...expected, trackWorkouts: true })).toBe(false);
    await ctx.storage.deleteAlarm();
  });
});

it("replays a lost planner tracking acknowledgement after restart before importing workouts", async () => {
  const { planner, api } = fixture();
  await api("task-plugins/fitness", "PUT", { enabled: true });
  const connection = bindings.GOOGLE_CONNECTION.getByName(crypto.randomUUID());
  const ownerId = planner.id.toString();
  await runInDurableObject(connection, async (_, ctx) => {
    const planner = bindings.USER_PLANNER.get(bindings.USER_PLANNER.idFromString(ownerId));
    oauthGrant(auth.scopes("google-health", directions));
    const confirm = vi
      .fn(async (account: string, since: number | null) =>
        planner.setWorkoutTracking(account, since),
      )
      .mockRejectedValueOnce(new Error("Planner unavailable"));
    const proxy = {
      setWorkoutTracking: confirm,
      fitnessImportEpoch: () => planner.fitnessImportEpoch(),
      applyWorkoutPage: (...args: Parameters<typeof planner.applyWorkoutPage>) =>
        planner.applyWorkoutPage(...args),
    };
    const local = {
      ...bindings,
      USER_PLANNER: { idFromString: () => planner.id, get: () => proxy },
    } as unknown as ConnectorEnv;
    storeConsent(ctx.storage, planner.id.toString(), false);
    await expect(new GoogleConnection(ctx, local).complete("grant", "fixture")).rejects.toThrow(
      "Planner unavailable",
    );
    const since = ctx.storage.kv.get<{ trackSince: number }>("grant")!.trackSince;
    expect(await ctx.storage.getAlarm()).not.toBeNull();
    vi.spyOn(healthApi, "googleHealth").mockReturnValue({
      workouts: async () => ({
        workouts: [
          {
            id: "run",
            activity: "running",
            start: new Date(since + 1).toISOString(),
            running: true,
            minutes: 30,
            elapsedMinutes: 30,
            km: 5,
          },
        ],
      }),
    });
    const restarted = new GoogleConnection(ctx, local);
    for (let i = 0; i < 3; i++) await restarted.alarm();
    expect(confirm.mock.calls).toEqual([
      ["test-account", since],
      ["test-account", since],
    ]);
    await ctx.storage.deleteAlarm();
  });
  expect((await api("tasks")).tasks).toHaveLength(1);
});

it("preserves and merges both push queues when keys rotate or an endpoint moves to a new device ID", async () => {
  const { planner } = fixture();
  await runInDurableObject(planner, (_, ctx) => {
    const service = new PlannerReminders(
      ctx.storage,
      {} as never,
      () => {},
      { WEB_PUSH_PUBLIC_KEY: "test", WEB_PUSH_PRIVATE_KEY: "test", WEB_PUSH_SUBJECT: "test" },
      ctx.id.toString(),
    );
    const sub = {
      endpoint: "https://push.example.test/device",
      keys: { auth: "original", p256dh: "test" },
    };
    const sql = ctx.storage.sql;
    service.subscribe("device", sub);
    sql.exec("INSERT INTO reminder_rule(id,kind,document,generation) VALUES('rule','at','{}','g')");
    sql.exec(
      "INSERT INTO reminder_notice(id,ruleId,generation,anchor,expires,created,title,body) VALUES('notice','rule','g',1,10,1,'test','test')",
    );
    sql.exec(
      "INSERT INTO reminder_push(noticeId,deviceId,due,attempt) VALUES('notice','device',3,1)",
    );
    service.queueWorkspacePush("inbox", 2);
    for (const [id, key] of [
      ["device", "rotated"],
      ["replacement", "new"],
    ] as const) {
      service.subscribe(id, { ...sub, keys: { ...sub.keys, auth: key } });
      expect(sql.exec("SELECT deviceId,due,attempt FROM reminder_push").toArray()).toEqual([
        { deviceId: id, due: 3, attempt: 1 },
      ]);
      expect(sql.exec("SELECT deviceId,due FROM workspace_push").toArray()).toEqual([
        { deviceId: id, due: 2 },
      ]);
      expect(sql.exec("SELECT id FROM reminder_device").toArray()).toEqual([{ id }]);
    }
    service.unsubscribe("replacement");
    expect(sql.exec("SELECT * FROM reminder_push").toArray()).toEqual([]);
    expect(sql.exec("SELECT * FROM workspace_push").toArray()).toEqual([]);
  });
});

it("retries an in-flight push on the renewed subscription when the old keys are rejected", async () => {
  const { planner } = fixture();
  const push = await import("../src/core/reminder-push.ts");
  await runInDurableObject(planner, async (_, ctx) => {
    const service = new PlannerReminders(
      ctx.storage,
      {} as never,
      () => {},
      { WEB_PUSH_PUBLIC_KEY: "test", WEB_PUSH_PRIVATE_KEY: "test", WEB_PUSH_SUBJECT: "test" },
      ctx.id.toString(),
    );
    const sql = ctx.storage.sql;
    const now = Date.now();
    const original = {
      endpoint: "https://push.example.test/device",
      keys: { auth: "original", p256dh: "test" },
    };
    const rotated = { ...original, keys: { ...original.keys, auth: "renewed" } };
    service.subscribe("device", original);
    sql.exec("INSERT INTO reminder_rule(id,kind,document,generation) VALUES('rule','at','{}','g')");
    sql.exec(
      "INSERT INTO reminder_notice(id,ruleId,generation,anchor,expires,created,title,body) VALUES('notice','rule','g',?,?,?,'test','test')",
      now,
      now + 60000,
      now,
    );
    sql.exec("INSERT INTO reminder_push(noticeId,deviceId,due) VALUES('notice','device',?)", now);

    const send = vi
      .spyOn(push, "sendReminderPush")
      .mockImplementationOnce(async () => {
        service.subscribe("device", rotated);
        return 400;
      })
      .mockResolvedValue(201);
    const commit = async <T>(f: () => T) => ctx.storage.transactionSync(f);
    await service.processDue(commit, now);
    await service.processDue(commit, now + 1000);
    expect(send.mock.calls.map(([, sub]) => sub.keys.auth)).toEqual(["original", "renewed"]);
    expect(sql.exec("SELECT * FROM reminder_push").toArray()).toEqual([]);
  });
});
