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

it("maps an observed Google type to a private activity and updates existing running credit once", async () => {
  const { planner, request } = plannerHarness();
  await request("task-plugins/fitness", "PUT", { enabled: true });
  const epoch = (await planner.fitnessImportEpoch())!;
  const day = "2026-11-27";
  const since = 1;
  await planner.setWorkoutTracking("watch", since);
  const row: RecordedWorkout = {
    id: "workout",
    activity: "sprint intervals",
    start: day + "T12:00:00.000Z",
    minutes: 22,
    elapsedMinutes: 25,
    km: 5,
    running: false,
  };
  const apply = () =>
    planner.applyWorkoutPage("watch", epoch, crypto.randomUUID(), [row], true, undefined, since);
  const metric = async (id: string) =>
    (await request(`plugin-metrics/fitness.${id}/series?from=${day}&to=2026-11-28`)).buckets[0].value;
  const map = (provider: string, sourceType: string, activityId: string | null) =>
    request("fitness/catalog/mapping", "PUT", { provider, sourceType, activityId });
  await apply();
  const [{ id }] = (await request("tasks")).tasks;
  expect((await request("fitness/catalog")).types).toContainEqual({
    provider: "google-health", sourceType: "SPRINT_INTERVALS", activityId: null, overridden: false,
  });
  const activity = await request("fitness/catalog/activities", "POST", {
    label: "Track sprints", kind: "cardio", family: "run",
  });
  expect((await map("apple-health", "HKWorkoutActivityTypeHighIntensityIntervalTraining", activity.id)).types)
    .toContainEqual({
      provider: "apple-health", sourceType: "HIGH_INTENSITY_INTERVAL_TRAINING",
      activityId: activity.id, overridden: true,
    });
  expect(await metric("run-distance")).toBeNull();

  await map("google-health", "SPRINT_INTERVALS", activity.id);
  await apply();
  expect((await request("tasks")).tasks).toMatchObject([{ id, title: "Track sprints" }]);
  expect(await request("tasks/" + id + "/details")).toMatchObject({
    wearable: { activity: row.activity, exercise: { id: activity.id, label: "Track sprints" } },
    subtypes: [{ data: { exerciseId: activity.id, activityKind: "cardio" } }],
  });
  expect(await metric("sessions")).toBe(1);
  expect(await metric("run-distance")).toBe(5);
  expect(await metric("run-minutes")).toBe(25);

  const other = plannerHarness();
  await other.request("task-plugins/fitness", "PUT", { enabled: true });
  expect((await other.request("fitness/catalog")).activities).not.toContainEqual(activity);
  await map("google-health", row.activity, null);
  expect((await request("tasks")).tasks).toMatchObject([{ id, title: "Sprint intervals" }]);
  expect(await metric("sessions")).toBe(1);
  expect(await metric("run-distance")).toBeNull();
});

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
  let failRead: "structured" | "text" | "capability" | undefined;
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
      if (params.name === "get_thread" && failRead) {
        return {
          isError: true,
          content: [{ type: "text", text: "Read unavailable for person@example.com" }],
          ...(failRead === "structured" && { _meta: { "google.com/error": {
            status: "FAILED_PRECONDITION", message: "Read blocked by policy.",
            details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "AdminPolicyBlock" }],
          } } }),
        };
      }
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
    if (url.host === "gmailmcp.googleapis.com") {
      const request = new Request(input, init);
      if (failRead === "capability") {
        const rpc = await request.clone().json<{ id: number; method: string }>();
        if (rpc.method === "tools/call") return Response.json({
          jsonrpc: "2.0", id: rpc.id, error: { code: -32021, message: "Missing required capability",
            data: { requiredCapabilities: { elicitation: { form: {} } } } },
        });
      }
      return server.fetch(request);
    }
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
    if (result.question) throw new Error("Unexpected approval");
    expect(result.messages.map((m) => m.id)).toEqual(["allowed"]);
    failRead = "structured";
    await expect(searchGoogleMail(auth, scope, () => true)).rejects.toThrow(
      "Google Gmail MCP get_thread failed — FAILED_PRECONDITION AdminPolicyBlock — Read blocked by policy.");
    failRead = "text";
    await expect(searchGoogleMail(auth, scope, () => true)).rejects.toThrow(
      "Google Gmail MCP get_thread failed — Read unavailable for [redacted]");
    failRead = "capability";
    await expect(searchGoogleMail(auth, scope, () => true)).rejects.toThrow(
      "Google requires an approval capability this client could not provide.");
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

it("keeps the original todo and one session when Google relabels a detected walk", async () => {
  const { planner, request } = plannerHarness();
  await request("task-plugins/fitness", "PUT", { enabled: true });
  const epoch = (await planner.fitnessImportEpoch())!;
  const day = "2026-11-28";
  const from = day + "T00:00:00.000Z",
    to = "2026-11-29T00:00:00.000Z";
  await planner.setWorkoutTracking("watch", 1);
  await runInDurableObject(planner, (_, ctx) => ctx.storage.kv.put("test:provider", "pass"));
  const walk: RecordedWorkout = {
    id: "detected",
    activity: "walking",
    start: day + "T10:00:05.000Z",
    minutes: 28,
    elapsedMinutes: 30,
    km: null,
    running: false,
    updatedAt: day + "T10:40:00Z",
  };
  const treadmill = {
    ...walk,
    id: "edited",
    start: day + "T10:00:00.000Z",
    activity: "treadmill walk",
    updatedAt: day + "T12:00:00Z",
    minutes: 28.5,
    km: 2.45,
  };
  const apply = (
    rows: RecordedWorkout[],
    scan = crypto.randomUUID(),
    complete = true,
    singlePage = true,
  ) =>
    planner.applyWorkoutPage(
      "watch",
      epoch,
      scan,
      rows,
      false,
      { from, to, complete, singlePage },
      1,
    );
  const tasks = async () => (await request("tasks")).tasks;
  await apply([walk]);
  const [first] = await tasks();
  const details = () => request("tasks/" + first.id + "/details");
  expect(await details()).toMatchObject({
    classification: "idle",
    task: { completed: true },
    wearable: { km: null },
    subtypes: [{ data: { exerciseId: "walk", activityKind: "cardio" } }],
    workflows: [{ status: "Recorded", actions: [] }],
  });
  const scan = crypto.randomUUID();
  await apply([treadmill], scan, false, false);
  expect(await tasks()).toEqual([first]);
  await apply([walk], scan, true, false);
  // Retry the last RPC, then replay both records in reverse order.
  await apply([walk], scan, true, false);
  await apply([walk, treadmill]);
  expect(await tasks()).toMatchObject([{ id: first.id, title: "Treadmill walk" }]);
  expect(await details()).toMatchObject({
    classification: "idle",
    wearable: { minutes: 28.5, elapsedMinutes: 30, km: 2.45 },
    subtypes: [
      {
        data: { exerciseId: "treadmill-walk", activity: "Treadmill walk", activityKind: "cardio" },
      },
    ],
    workflows: [
      {
        status: "Recorded",
        actions: [],
        properties: expect.arrayContaining([
          { label: "Active time", value: "28.5 min" },
          { label: "Distance", value: "2.45 km" },
        ]),
      },
    ],
  });
  const [summary] = await request("tasks/summaries", "POST", { ids: [first.id] });
  expect(summary.types[0].status).toBe("Recorded");
  expect(summary.inlays[0].value).toBe("28.5 active min · 2.45 km");
  const metric = async (id: string) =>
    (await request("plugin-metrics/fitness." + id + "/series?from=" + day + "&to=2026-11-29"))
      .buckets[0].value;
  expect(await metric("sessions")).toBe(1);
  expect(await metric("distance")).toBe(2.45);
  // A second walk, then a same-ID correction and a replacement-ID-only correction.
  const later = { ...walk, id: "later", start: day + "T11:00:00.000Z" };
  await apply([later, { ...treadmill, activity: "walking", km: 0 }]);
  expect((await details()).wearable.km).toBe(0);
  expect((await details()).task.title).toBe("Walking");
  await apply([later, { ...treadmill, id: "third" }]);
  expect((await details()).task.title).toBe("Treadmill walk");
  expect(await metric("sessions")).toBe(2);
  expect(await tasks()).toHaveLength(2);
  await runInDurableObject(planner, (_, ctx) => {
    expect(ctx.storage.sql.exec("SELECT * FROM task_classification").toArray()).toHaveLength(0);
    expect(ctx.storage.kv.get("test:calls") ?? 0).toBe(0);
  });
});

it("repairs an untouched pair of todos imported before exercise reconciliation", async () => {
  const { planner, request } = plannerHarness();
  await request("task-plugins/fitness", "PUT", { enabled: true });
  const epoch = (await planner.fitnessImportEpoch())!;
  await planner.setWorkoutTracking("watch", 1);
  const start = "2026-11-28T08:00:00.000Z";
  const walk = {
    id: "old",
    activity: "walking",
    start,
    minutes: 20,
    elapsedMinutes: 20,
    km: 1,
    running: false,
  };
  const treadmill = { ...walk, id: "edit", activity: "treadmill walk" };
  const apply = (rows: RecordedWorkout[]) =>
    planner.applyWorkoutPage("watch", epoch, crypto.randomUUID(), rows, true, undefined, 1);
  await apply([walk, { ...treadmill, start: "2026-11-28T09:00:00.000Z" }]);
  // The old importer keyed only on Google's resource name, so both overlapping
  // rows could already have their own link and completed task.
  await runInDurableObject(planner, (_, ctx) => {
    ctx.storage.sql.exec("UPDATE connected_workout SET start=? WHERE id='edit'", start);
    ctx.storage.sql.exec(
      "UPDATE task_subtype SET document=json_object('activity',lower(json_extract(document,'$.activity'))) WHERE typeId='fitness.activity'",
    );
  });
  expect((await request("tasks")).tasks).toHaveLength(2);
  await apply([treadmill, walk]);
  const plan = await request("tasks");
  expect(plan.tasks).toMatchObject([{ title: "Treadmill walk", completed: true }]);
  const details = await request("tasks/" + plan.tasks[0].id + "/details");
  expect(details.subtypes[0].data).toMatchObject({
    exerciseId: "treadmill-walk",
    activityKind: "cardio",
  });
  expect(details.workflows[0].status).toBe("Recorded");
  const series = await request(
    "plugin-metrics/fitness.sessions/series?from=2026-11-28&to=2026-11-29",
  );
  expect(series.buckets[0].value).toBe(1);
});
