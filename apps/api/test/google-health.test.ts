import {OAuth2Client} from "google-auth-library";
import {RecoveryStore,sleepScope,vitalsScope} from "../src/connectors/recovery.ts";
import { googleHealth } from "../src/connectors/google-health.ts";
import { reconciledSessions, replacementIds } from "../src/connectors/workout-reconciliation.ts";
import { importWorkoutPage } from "../src/connectors/workout-intake.ts";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { env, runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vite-plus/test";
import type { ConnectorEnv, GoogleConnection } from "../src/connectors/connection.ts";
import { scopes, seal } from "../src/connectors/auth.ts";
import app from "../src/app.ts";
import { reportingDay, nextReportDay } from "../src/interfaces/plugin-reports.ts";

it("imports wearable workouts through the Google connection and reconciles Fitness goals and reports", async () => {
  const bindings = env as unknown as ConnectorEnv;
  const planner = bindings.USER_PLANNER.getByName("dev:local");
  const connection = bindings.GOOGLE_CONNECTION.getByName("google-health/" + planner.id);
  const testEnv = { ...env, ...bindings, APP_ENV: "development" as const };
  const base = "http://localhost/api/connections/google-health";
  async function request(path: string, method = "GET", body?: object) {
    const result = await planner.fetch("https://planner.test/api/" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await result.text();
    expect(result.ok, path + ": " + text).toBe(true);
    return text ? JSON.parse(text) : null;
  }
  const response = await app.request(
    base + "/authorize",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    },
    testEnv,
  );
  expect(response.status).toBe(200);
  const consent = new URL(((await response.json()) as { url: string }).url);
  expect(consent.searchParams.get("scope")?.split(" ")).toEqual([
    "openid",
    "email",
    "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
  ]);
  expect(consent.searchParams.get("redirect_uri")).toBe(
    "https://twodo.example/api/connections/google-health/callback",
  );

  const installed = Date.now();
  const start = new Date(installed - 65 * 60_000);
  const date = reportingDay("UTC", start);
  const rows = (km: number, elapsed: number) => [
    {
      dataPointName: "users/test/dataTypes/exercise/dataPoints/1234",
      exercise: {
        exerciseType: "RUNNING",
        activeDuration: "1680s",
        updateTime: new Date(installed).toISOString(),
        interval: {
          startTime: start.toISOString(),
          endTime: new Date(+start + elapsed * 60_000).toISOString(),
        },
        metricsSummary: { distanceMillimeters: km * 1_000_000 },
      },
    },
  ];
  let exercises = rows(4.2, 32);
  const olderStart = new Date(+start - 45 * 86_400_000);
  const older = rows(2, 20)[0];
  older.dataPointName += "-old";
  older.exercise.interval = {
    startTime: olderStart.toISOString(),
    endTime: new Date(+olderStart + 20 * 60_000).toISOString(),
  };
  let historical = [older];
  const windows: string[] = [];
  let incomplete = false;
  let failNext = false;
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "renamed", alg: "RS256" };
  const renamedToken = await new SignJWT({ email: "renamed@example.test", email_verified: true })
    .setSubject("fixture")
    .setIssuer("https://accounts.google.com")
    .setAudience("test-client")
    .setIssuedAt()
    .setExpirationTime("5m")
    .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
    .sign(privateKey);
  const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.endsWith("/certs")) return Response.json({ keys: [jwk] });
    if (url.host === "oauth2.googleapis.com")
      return Response.json({
        access_token: "test-access",
        expires_in: 3600,
        token_type: "Bearer",
        refresh_token: "renewed",
        id_token: renamedToken,
        scope: scopes("google-health", { importEvents: false, exportEvents: false }).join(" "),
      });
    expect(url.host + url.pathname).toBe(
      "health.googleapis.com/v4/users/me/dataTypes/exercise/dataPoints:reconcile",
    );
    expect(url.searchParams.get("dataSourceFamily")).toBe(
      "users/me/dataSourceFamilies/google-wearables",
    );
    const filter = url.searchParams.get("filter")!;
    const [, from, to] =
      /exercise\.interval\.civil_start_time >= "([^"]+)" AND exercise\.interval\.civil_start_time < "([^"]+)"/.exec(
        filter,
      )!;
    if (failNext) {
      failNext = false;
      return Response.json({ error: { message: "temporary" } }, { status: 503 });
    }
    if (incomplete) {
      incomplete = false;
      return Response.json({ dataPoints: [], nextPageToken: "page-two" });
    }
    windows.push(from);
    return Response.json({
      dataPoints: [...historical, ...exercises].filter((row) => {
        const day = row.exercise.interval.startTime.slice(0, 10);
        return from <= day && day < to;
      }),
    });
  });
  const tick = () =>
    runInDurableObject(connection, async (obj, ctx) => {
      await (obj as GoogleConnection).alarm();
      // Drive subsequent pages explicitly instead of racing the runtime's 1ms alarm.
      await ctx.storage.deleteAlarm();
      return !!(ctx.storage.kv.get("workout-scan") || ctx.storage.kv.get("workout-recent-scan"));
    });
  async function sync() {
    for (let i = 0; i < 6; i++) {
      const scanning = await tick();
      expect((await connection.status("google-health")).error).toBeNull();
      if (!scanning) return;
    }
    throw new Error("Scan failed to finish");
  }
  const series = async (metric: string) =>
    (
      await request(
        "plugin-metrics/fitness." +
          metric +
          "/series?bucket=day&weekStart=1&from=" +
          date +
          "&to=" +
          nextReportDay(date),
      )
    ).buckets[0];
  try {
    const token = await seal(
      "test-refresh",
      "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      connection.id.toString(),
    );
    await runInDurableObject(connection, (_, ctx) =>
      ctx.storage.kv.put("grant", {
        kind: "google-health",
        planner: planner.id.toString(),
        account: "fixture",
        email: "fixture@example.com",
        sub: "fixture",
        token,
        permissions: scopes("google-health", { importEvents: false, exportEvents: false }),
        options: { importEvents: false, exportEvents: false },
        installed: installed - 60 * 86_400_000,
      }),
    );
    await tick();
    expect((await connection.status("google-health")).error).toContain("Enable Fitness");
    expect(transport).not.toHaveBeenCalled();
    await request("task-plugins/fitness", "PUT", { enabled: true });
    const goal = await request("planner-goals", "POST", {
      id: crypto.randomUUID(),
      title: "5 km in 30 minutes",
      subtype: { typeId: "fitness.run-performance", version: 1, data: { km: 5, minutes: 30 } },
    });
    const weekly = await request("planner-goals", "POST", {
      id: crypto.randomUUID(),
      title: "Three activities",
      subtype: {
        typeId: "fitness.weekly-activity",
        version: 1,
        data: { count: 3 },
      },
    });
    const oldDay = olderStart.toISOString().slice(0, 10);
    const oldDistance = async () =>
      (
        await request(
          "plugin-metrics/fitness.distance/series?from=" + oldDay + "&to=" + nextReportDay(oldDay),
        )
      ).buckets[0].value;
    const scanMarker = async () =>
      runInDurableObject(
        planner,
        (_, ctx) =>
          ctx.storage.sql
            .exec<{ scan: string }>(
              "SELECT scan FROM connected_workout WHERE id=?",
              rows(0, 0)[0].dataPointName,
            )
            .one().scan,
      );
    const achieved = async () =>
      (await request("planner-goals")).find((g: { id: string }) => g.id === goal.id).achieved;
    await sync();
    expect(await oldDistance()).toBe(2);
    const marker = await scanMarker();
    windows.length = 0;
    older.exercise.metricsSummary.distanceMillimeters = 3_000_000;
    await sync();
    expect(windows).toHaveLength(1);
    expect(await scanMarker()).toBe(marker);
    expect(await oldDistance()).toBe(2);
    const expireFullSweep = () =>
      runInDurableObject(connection, (_, ctx) =>
        ctx.storage.kv.put("workout-last-full", installed - 8 * 86_400_000),
      );
    const newConsent = await connection.begin(planner.id.toString(), "google-health", {
      importEvents: false,
      exportEvents: false,
    });
    if (!newConsent.url) throw new Error("Missing consent URL");
    expect(
      await connection.complete(new URL(newConsent.url).searchParams.get("state")!, "fixture"),
    ).toBeNull();
    expect((await connection.status("google-health")).account).toBe("renamed@example.test");
    expect(await oldDistance()).toBe(2);
    await expireFullSweep();
    await sync();
    expect(await oldDistance()).toBe(3);
    expect(await series("sessions")).toMatchObject({ value: 1, known: 1 });
    expect(await series("minutes")).toMatchObject({ value: 28 });
    const progress = await request("planner-goals/" + weekly.id + "/progress?day=" + date);
    expect(progress.label).toContain("1 of 3 sessions");
    expect(await series("distance")).toMatchObject({ value: 4.2 });
    expect(await achieved()).toBe(false);
    const recent = await app.request(base + "/workouts", {}, testEnv);
    expect(await recent.json()).toEqual([
      { activity: "running", start: start.toISOString(), minutes: 28, km: 4.2 },
      { activity: "running", start: olderStart.toISOString(), minutes: 28, km: 3 },
    ]);
    exercises = rows(5, 32);
    await sync();
    expect(await series("run-minutes")).toMatchObject({ value: 32 });
    expect(await achieved()).toBe(false);
    exercises = rows(5, 29);
    await sync();
    expect(await achieved()).toBe(true);
    exercises = [];
    incomplete = true;
    await tick();
    failNext = true;
    await tick();
    expect((await connection.status("google-health")).error).toContain("Retrying");
    expect(await achieved()).toBe(true);
    await sync();
    expect(await series("sessions")).toMatchObject({ value: null, known: 0 });
    expect(await oldDistance()).toBe(3);
    historical = [];
    await expireFullSweep();
    await sync();
    expect(await oldDistance()).toBeNull();
    expect(await achieved()).toBe(false);
    exercises = rows(5, 29);
    await sync();
    expect(await achieved()).toBe(true);
    expect((await app.request(base, { method: "DELETE" }, testEnv)).status).toBe(204);
    expect(await achieved()).toBe(false);
    expect(await series("sessions")).toMatchObject({ value: null });
  } finally {
    transport.mockRestore();
  }
});

it("resumes a pre-upgrade full cursor and keeps recent cursors separate for rollback", async () => {
  const connection = (env as unknown as ConnectorEnv).GOOGLE_CONNECTION.getByName(
    crypto.randomUUID(),
  );
  await runInDurableObject(connection, async (_, ctx) => {
    const kv = ctx.storage.kv;
    const source = { workouts: vi.fn().mockResolvedValue({ workouts: [] }) };
    const apply = vi.fn().mockResolvedValue(true);
    kv.put("workout-scan", {
      id: "old",
      epoch: "one",
      earliest: "2026-09-01",
      from: "2026-09-01",
      to: "2026-10-01",
      page: "resume",
    });
    expect(await importWorkoutPage(kv, source, Date.now(), "one", apply)).toBe("complete");
    expect(source.workouts).toHaveBeenCalledWith("2026-09-01", "2026-10-01", "resume");
    expect(apply).toHaveBeenLastCalledWith("old", [], true, undefined);
    source.workouts.mockResolvedValueOnce({ workouts: [], nextPage: "more" });
    expect(await importWorkoutPage(kv, source, Date.now(), "one", apply)).toBe("continue");
    expect(kv.get("workout-scan")).toBeUndefined();
    expect(kv.get("workout-recent-scan")).toBeTruthy();
    expect(await importWorkoutPage(kv, source, Date.now(), "one", apply)).toBe("complete");
    expect(apply).toHaveBeenLastCalledWith(
      expect.any(String),
      [],
      false,
      expect.objectContaining({ complete: true, singlePage: false }),
    );
  });
});

it("uses the newest exercise revision and keeps ambiguous simultaneous recordings separate", () => {
  const walk = {
    id: "walk",
    activity: "walking",
    start: "2026-11-28T10:00:00Z",
    minutes: 20,
    elapsedMinutes: 20,
    km: null,
    running: false,
    updatedAt: "2026-11-28T12:00:00Z",
  };
  const earlierEdit = {
    ...walk,
    id: "treadmill",
    activity: "treadmill walk",
    updatedAt: "2026-11-28T11:00:00Z",
  };
  expect(reconciledSessions([earlierEdit, walk])).toEqual([walk]);
  const simultaneous = { ...walk, id: "second" };
  expect(reconciledSessions([walk, simultaneous, earlierEdit])).toHaveLength(3);
  expect(replacementIds([walk, simultaneous], [earlierEdit]).size).toBe(0);
  expect(replacementIds([walk], [earlierEdit, simultaneous]).size).toBe(0);
});

it("reads only opted-in daily wearable rollups and retains real zero steps", async()=>{
  const stub=env.USER_PLANNER.getByName(crypto.randomUUID());
  await runInDurableObject(stub,async(_,ctx)=>{
    const service=new RecoveryStore(ctx.storage);
    const auth=new OAuth2Client({transporterOptions:{fetchImplementation:(url,init)=>fetch(url,init)}});auth.setCredentials({access_token:"synthetic"});
    const now=Date.parse("2026-12-01T12:00:00Z"), scopes=["https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",vitalsScope];
    const sample={year:2026,month:12,day:1};
    const transport=vi.spyOn(globalThis,"fetch").mockImplementation(async(input)=>{
      const url=new URL(input instanceof Request?input.url:String(input));
      const steps=url.pathname.includes("/steps/");
      expect(url.pathname.endsWith("dataPoints:dailyRollUp")).toBe(true);
      return Response.json({rollupDataPoints:[{civilStartTime:{date:sample},...(steps?{steps:{countSum:"0"}}:{heartRate:{beatsPerMinuteAvg:73}})}]});
    });
    try{
      await service.sync(auth,scopes,now,false,false);expect(transport).not.toHaveBeenCalled();
      for(let i=0;i<8;i++)await service.sync(auth,scopes,now+i,false,true);
      expect(service.days("2026-12-01","2026-12-02")[0].readings).toEqual(expect.arrayContaining([expect.objectContaining({metric:"steps",value:0}),expect.objectContaining({metric:"averageHr",value:73})]));
      service.restrict(scopes,false,false);
      expect(service.days("2026-12-01","2026-12-02")).toEqual([]);
    } finally {transport.mockRestore();}
  });
});

it("skips single malformed Google Health workouts without aborting the page and backs off RecoveryStore errors with Retry-After (M15)", async () => {
  const auth = new OAuth2Client({
    transporterOptions: { fetchImplementation: (url, init) => fetch(url, init) },
  });
  auth.setCredentials({ access_token: "synthetic", expiry_date: Date.now() + 3_600_000 });
  const now = Date.parse("2026-12-01T12:00:00Z");
  const start = new Date(now - 3_600_000).toISOString();
  const end = new Date(now - 1_800_000).toISOString();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const transport = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    Response.json({
      dataPoints: [
        { dataPointName: "bad-incomplete", exercise: { exerciseType: "RUNNING" } },
        {
          dataPointName: "bad-distance",
          exercise: {
            exerciseType: "RUNNING",
            interval: { startTime: start, endTime: end },
            metricsSummary: { distanceMillimeters: -500 },
          },
        },
        {
          dataPointName: "good-run",
          exercise: {
            exerciseType: "RUNNING",
            interval: { startTime: start, endTime: end },
            metricsSummary: { distanceMillimeters: 5_000_000 },
          },
        },
      ],
    }),
  );
  try {
    const page = await googleHealth(auth).workouts("2026-12-01", "2026-12-02");
    expect(page.workouts).toHaveLength(1);
    expect(page.workouts[0]).toMatchObject({ id: "good-run", km: 5, minutes: 30 });
    expect(warn).toHaveBeenCalledTimes(2);
  } finally {
    warn.mockRestore();
    transport.mockRestore();
  }

  // RecoveryStore Retry-After + exponential backoff + reset on success.
  const stub = env.USER_PLANNER.getByName(crypto.randomUUID());
  await runInDurableObject(stub, async (_, ctx) => {
    const service = new RecoveryStore(ctx.storage);
    let call = 0;
    const retryTransport = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      call++;
      if (call === 1)
        return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "180" },
        });
      if (call === 2)
        return Response.json({ error: { message: "temp" } }, { status: 503 });
      return Response.json({ rollupDataPoints: [], dataPoints: [] });
    });
    try {
      const first = await service.sync(auth, [sleepScope], now, true, false);
      expect(first.error).toBe(true);
      expect(first.delay).toBeGreaterThanOrEqual(180_000);

      // Advance past first backoff: second consecutive failure backs off to 120s (2 * 60s).
      const second = await service.sync(auth, [sleepScope], now + first.delay, true, false);
      expect(second.error).toBe(true);
      expect(second.delay).toBe(120_000);

      // Advance past second backoff: success clears failure count and schedules normal 15m poll.
      const third = await service.sync(
        auth,
        [sleepScope],
        now + first.delay + second.delay,
        true,
        false,
      );
      expect(third.error).toBe(false);
      expect(third.delay).toBe(900_000);
      expect(ctx.storage.kv.get("recovery-failures/sleep")).toBeUndefined();
    } finally {
      retryTransport.mockRestore();
    }
  });
});
