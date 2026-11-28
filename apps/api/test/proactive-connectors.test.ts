import { env, runInDurableObject } from "cloudflare:test";
import { it, expect, vi } from "vite-plus/test";
import { OAuth2Client } from "google-auth-library";
import { gmailInbox } from "../src/connectors/google.ts";
import { RecoveryStore, vitalsScope, sleepScope } from "../src/connectors/recovery.ts";
import { requestedMail, searchGoogleMail } from "../src/connectors/gmail-history.ts";
import type { ConnectorEnv } from "../src/connectors/connection.ts";
import type { MailArrival } from "../src/core/mail-attention.ts";
import type { RecordedWorkout } from "../src/interfaces/connectors.ts";

const bindings = env as unknown as ConnectorEnv;
function testAuth() {
  const client = new OAuth2Client({
    transporterOptions: { fetchImplementation: (input, init) => fetch(input, init) },
  });
  client.setCredentials({ access_token: "fixture" });
  return client;
}
function plannerHarness() {
  const owner = "test:" + crypto.randomUUID(),
    planner = bindings.USER_PLANNER.getByName(owner);
  async function request(path: string, method = "GET", body?: object) {
    const res = await planner.fetch("https://local/api/" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    expect(res.ok, path + " " + text).toBe(true);
    return text ? JSON.parse(text) : null;
  }
  return { owner, planner, request };
}
it("matches a date-only run, records an unplanned ride, reviews ambiguity and preserves one credit across replay and withdrawal", async () => {
  const { planner, request } = plannerHarness();
  await request("task-plugins/fitness", "PUT", { enabled: true });
  const day = "2026-11-27",
    since = Date.parse(day) - 1;
  const epoch = (await planner.fitnessImportEpoch())!;
  await planner.setWorkoutTracking("account", since);
  const planned = async (title: string) => {
    const task = await request("tasks", "POST", { title, schedule: { type: "day", date: day } });
    await request("tasks/" + task.id + "/subtypes/fitness.activity", "PUT", {
      revision: null,
      data: { activity: "run" },
    });
    return task.id;
  };
  // A new plain todo can arrive before background classification has attached Fitness.
  const { id } = await request("tasks", "POST", {
    title: "Go for a run",
    schedule: { type: "day", date: day },
  });
  const run: RecordedWorkout = {
    id: "run-id",
    start: day + "T21:00:00Z",
    minutes: 27,
    elapsedMinutes: 30,
    activity: "running",
    running: true,
    km: 5,
  };
  const ride = { ...run, id: "ride-id", activity: "cycling", running: false, km: 7 };
  const apply = (rows: RecordedWorkout[]) =>
    planner.applyWorkoutPage("account", epoch, crypto.randomUUID(), rows, true, undefined, since);
  await apply([run, ride]);
  await apply([run, ride]);
  expect((await request("tasks")).tasks).toHaveLength(2);
  expect(await request("tasks/" + id + "/details")).toMatchObject({
    task: { completed: true },
    wearable: { km: 5, minutes: 27, elapsedMinutes: 30 },
  });
  const series = () =>
    request("plugin-metrics/fitness.sessions/series?from=" + day + "&to=2026-11-28");
  expect((await series()).buckets[0].value).toBe(2);
  await apply([{ ...run, km: 6 }, ride]);
  expect((await request("tasks/" + id + "/details")).wearable.km).toBe(6);
  const a = await planned("Run A"),
    b = await planned("Run B");
  const second = { ...run, id: "second-run" };
  await apply([run, ride, second]);
  const q = (await request("agent/inbox?view=action")).items.find(
    (x: { kind: string }) => x.kind === "question",
  );
  expect(q.choices.join(" ")).toContain("Run A");
  expect(q.choices.join(" ")).toContain("Run B");
  await request("agent/inbox/" + q.id + "/decision", "POST", {
    version: q.version,
    decision: "answer",
    answer: q.choices.find((x: string) => x.includes("Run A")),
  });
  expect((await request("tasks/" + a)).completed).toBe(true);
  expect((await request("tasks/" + b)).completed).toBe(false);
  await apply([second]);
  expect((await request("tasks/" + id)).completed).toBe(false);
  expect((await request("tasks")).tasks).toHaveLength(3);
  expect((await series()).buckets[0].value).toBe(1);
});
it("creates one Gmail proposal, delivers it to Main and fences revoked analysis", async () => {
  const { owner, planner, request } = plannerHarness();
  const since = Date.now() - 10000;
  await planner.rememberConnectorOwner(owner);
  await planner.setMailConsent(since);
  const mail: MailArrival = {
    id: "arrival",
    thread: "conversation",
    since,
    receivedAt: Date.now(),
    source: "https://mail.google.com/mail/#all/example",
    decision: {
      mode: "now",
      summary: "Slides due",
      evidence: "Send the slides Wednesday",
      actions: [{ title: "Send the slides", due: "2026-12-02", prior: null, withdraw: false }],
      needsBody: false,
    },
  };
  await planner.receiveMail(mail);
  await planner.receiveMail(mail);
  const items = (await request("agent/inbox?view=action")).items;
  expect(items).toHaveLength(1);
  await runInDurableObject(planner, async (obj, ctx) => {
    await obj.alarm();
    expect(
      ctx.storage.sql
        .exec("SELECT item FROM agent_item_link WHERE chat='me' AND item=?", items[0].id)
        .toArray(),
    ).toHaveLength(1);
    expect(
      ctx.storage.sql
        .exec("SELECT count(*) AS n FROM agent_delivery WHERE type='gmail_attention'")
        .one().n,
    ).toBe(1);
    await ctx.storage.deleteAlarm();
  });
  await request("agent/inbox/" + items[0].id + "/decision", "POST", {
    decision: "approve",
    version: items[0].version,
  });
  expect((await request("tasks")).tasks[0].due).toEqual({ type: "day", date: "2026-12-02" });
  await planner.setMailConsent(null);
  await planner.receiveMail({ ...mail, id: "late" });
  expect((await request("agent/inbox?view=action")).items).toHaveLength(0);
});
it("checks the arrival timestamp before fetching a Gmail excerpt", async () => {
  const auth = testAuth();
  const net = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({ internalDate: "100", labelIds: ["INBOX"] }));
  try {
    expect(await gmailInbox(auth, "fixture").excerpt!("old", 200)).toBeNull();
    expect(net).toHaveBeenCalledTimes(1);
    expect(String(net.mock.calls[0][0])).not.toContain("snippet");
  } finally {
    net.mockRestore();
  }
});
it("collects daily recovery without Fitness and computes medians from prior observed days", async () => {
  const conn = bindings.GOOGLE_CONNECTION.getByName(crypto.randomUUID());
  await runInDurableObject(conn, async (_, ctx) => {
    const store = new RecoveryStore(ctx.storage);
    const auth = testAuth();
    const now = Date.parse("2026-11-28T14:00Z");
    const net = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname.includes("/sleep/"))
        return Response.json({
          dataPoints: [
            {
              sleep: {
                metadata: { mainSleep: true },
                interval: { civilEndTime: { date: { year: 2026, month: 11, day: 28 } } },
                summary: { minutesAsleep: "444" },
              },
            },
          ],
        });
      return Response.json({
        dataPoints: Array.from({ length: 8 }, (_, i) =>
          url.pathname.includes("resting-heart-rate")
            ? {
                dailyRestingHeartRate: {
                  date: { year: 2026, month: 11, day: 21 + i },
                  beatsPerMinute: i === 7 ? "62" : "58",
                },
              }
            : {
                dailyHeartRateVariability: {
                  date: { year: 2026, month: 11, day: 21 + i },
                  averageHeartRateVariabilityMilliseconds: 42,
                },
              },
        ),
      });
    });
    try {
      expect((await store.sync(auth, [sleepScope, vitalsScope], now)).error).toBe(false);
      const [today] = store.days("2026-11-28", "2026-11-29");
      expect(today.readings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ metric: "restingHr", median: 58, value: 62, samples: 7 }),
          expect.objectContaining({ metric: "sleep", median: null, value: 444 }),
        ]),
      );
      store.restrict([sleepScope]);
      expect(store.days("2026-11-28", "2026-11-29")[0].readings).toHaveLength(1);
    } finally {
      net.mockRestore();
    }
  });
});

it("uses the remote Gmail MCP protocol and excludes neighboring messages from search results", async () => {
  const { createMcpHandler, Server } = await import("@modelcontextprotocol/server");
  const calls: string[] = [];
  const server = createMcpHandler(() => {
    const s = new Server({ name: "fixture-gmail", version: "1" }, { capabilities: { tools: {} } });
    s.setRequestHandler("tools/list", () => ({
      tools: ["search_threads", "get_message", "get_thread"].map((name) => ({
        name,
        inputSchema: { type: "object" as const },
      })),
    }));
    s.setRequestHandler("tools/call", ({ params }) => {
      calls.push(params.name);
      const value =
        params.name === "search_threads"
          ? { threads: [{ id: "thread" }] }
          : {
              messages: [
                {
                  id: "allowed",
                  subject: "Maya's slides",
                  viewUrl: "https://mail.google.com/mail/#all/allowed",
                },
                { id: "outside", subject: "Unrelated older message" },
              ],
            };
      return { content: [{ type: "text", text: JSON.stringify(value) }] };
    });
    return s;
  });
  const auth = testAuth();
  const net = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host === "gmailmcp.googleapis.com") return server.fetch(new Request(input, init));
    return Response.json({ messages: [{ id: "allowed", threadId: "thread" }] });
  });
  const model = (explicit: boolean) => ({
    run: async () =>
      Response.json({
        response: {
          explicit,
          quote: "find Maya's email",
          query: "slides",
          thread: true,
          body: true,
        },
      }),
  });
  try {
    expect(await requestedMail(model(false), "Plan my day", "today")).toBeNull();
    expect(net).not.toHaveBeenCalled();
    const scope = (await requestedMail(
      model(true),
      "Please find Maya's email thread about the slides",
      "today",
    ))!;
    const result = await searchGoogleMail(auth, scope, () => true);
    expect(calls).toEqual(["search_threads", "get_thread"]);
    expect(result.messages.map((m) => m.id)).toEqual(["allowed"]);
    await expect(searchGoogleMail(auth, scope, () => false)).rejects.toThrow("ended");
  } finally {
    net.mockRestore();
  }
});

it("offers the existing manual session and counts only the selected source", async () => {
  const { planner, request } = plannerHarness();
  await request("task-plugins/fitness", "PUT", { enabled: true });
  const epoch = (await planner.fitnessImportEpoch())!,
    day = "2026-11-27";
  await planner.setWorkoutTracking("account", 1);
  const { id } = await request("tasks", "POST", {
    title: "Training log",
    completed: true,
    schedule: null,
  });
  await request("tasks/" + id + "/subtypes/fitness.activity", "PUT", {
    revision: null,
    data: { activity: "running" },
  });
  const wf = (await request("tasks/" + id + "/details")).workflows[0];
  await request("tasks/" + id + "/subtypes/fitness.activity/actions/log", "POST", {
    commandId: crypto.randomUUID(),
    installationEpoch: wf.installationEpoch,
    taskRevision: wf.taskRevision,
    subtypeRevision: wf.subtypeRevision,
    workflowRevision: wf.workflowRevision,
    input: { day, minutes: 24, activity: "running", km: 5 },
  });
  const row = {
    id: "recorded",
    start: day + "T08:00:00Z",
    activity: "running",
    minutes: 26,
    elapsedMinutes: 27,
    running: true,
    km: 5.1,
  };
  await planner.applyWorkoutPage("account", epoch, "test", [row], true, undefined, 1);
  const item = (await request("agent/inbox?view=action")).items.find(
    (i: { kind: string }) => i.kind === "question",
  );
  const answer = item.choices.find((label: string) => label.includes("count manual log"));
  expect(answer).toBeTruthy();
  await request("agent/inbox/" + item.id + "/decision", "POST", {
    version: item.version,
    decision: "answer",
    answer,
  });
  for (const [metric, value] of [
    ["sessions", 1],
    ["minutes", 24],
    ["distance", 5],
  ]) {
    const series = await request(
      "plugin-metrics/fitness." + metric + "/series?from=" + day + "&to=2026-11-28",
    );
    expect(series.buckets[0].value).toBe(value);
  }
  await planner.clearWearableWorkouts("account");
  expect((await request("tasks/" + id)).completed).toBe(true);
});
