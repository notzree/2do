import { env, runInDurableObject, SELF } from "cloudflare:test";
import { expect, it, vi } from "vite-plus/test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { OAuth2Client } from "google-auth-library";
import { EmailCursorExpired } from "../src/interfaces/connectors.ts";
import { MailSuggestions } from "../src/connectors/mail-suggestions.ts";
import { readMailPage } from "../src/connectors/mail-intake.ts";
import { googleCalendar, googleEvent, gmailInbox } from "../src/connectors/google.ts";
import type { ConnectorEnv, GoogleConnection } from "../src/connectors/connection.ts";
import type { Calendar, Email, CalendarEvent, EventFields } from "../src/interfaces/connectors.ts";
import { reconcileExport, type ExportRow } from "../src/core/calendar-sync.ts";
import { configurationIssue, connectorOrigin, gmailAgentConnectionName, seal, scopes } from "../src/connectors/auth.ts";
import { CalendarWatches } from "../src/connectors/calendar-watches.ts";
import { connectionOperations } from "../src/routes/connections.ts";
import mcpTools from "../src/mcp/tools.json";
import app from "../src/app.ts";
import { task } from "../src/interfaces/plan.ts";

const bindings = env as unknown as ConnectorEnv;
const disabled = { importEvents: false, exportEvents: false };
const both = { importEvents: true, exportEvents: true };
const primary: EventFields = {
  title: "Appointment",
  schedule: { type: "day", date: "2026-12-03" },
};
const other: EventFields = { ...primary, schedule: { type: "day", date: "2026-12-04" } };

it("installs Gmail using PKCE and receives individual, deduplicated inbox IDs through signed Pub/Sub delivery", async () => {
  const planner = bindings.USER_PLANNER.idFromName("dev:local").toString();
  const stub = bindings.GOOGLE_CONNECTION.getByName("gmail/" + planner);
  const agent = bindings.GOOGLE_CONNECTION.getByName(gmailAgentConnectionName(planner));
  const plannerStub = bindings.USER_PLANNER.getByName("dev:local");
  const owner = "inbox@example.com";
  const sender = "push@test.example";
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  const sign = (email: string, aud: string, subject = email) =>
    new SignJWT({ email, email_verified: true })
      .setSubject(subject)
      .setIssuer("https://accounts.google.com")
      .setAudience(aud)
      .setProtectedHeader({ alg: "RS256", kid: "fixture" })
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
  let idToken = await sign(owner, "test-client");
  let revoked = false;
  const push = await sign(sender, "https://twodo.example/hooks/gmail");
  const keys = { keys: [{ ...jwk, kid: "fixture", alg: "RS256" }] };
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.includes("/certs")) return Response.json(keys);
    if (url.host === "oauth2.googleapis.com") {
      if (revoked && String(init?.body).includes("grant_type=refresh_token"))
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      if (!String(init?.body).includes("refresh_token"))
        expect(String(init?.body)).toContain("code_verifier");
      return Response.json({
        access_token: "fixture-access",
        expires_in: 30,
        token_type: "Bearer",
        refresh_token: "fixture-refresh",
        id_token: idToken,
        scope: scopes("gmail", disabled).join(" "),
      });
    }
    if (url.pathname.endsWith("/watch"))
      return Response.json({ historyId: "100", expiration: String(Date.now() + 86_400_000) });
    if (url.pathname.endsWith("/messages")) return Response.json({ messages: [] });
    if (url.pathname.endsWith("/history"))
      return Response.json({
        historyId: "101",
        history: [
          {
            messagesAdded: [
              { message: { id: "one", threadId: "thread", labelIds: ["INBOX"] } },
              { message: { id: "two", labelIds: ["INBOX"] } },
            ],
          },
        ],
      });
    if (url.pathname.endsWith("/stop")) return new Response(null, { status: 204 });
    throw new Error("Unexpected fixture request " + url.pathname);
  });
  try {
    const testEnv = {
      ...env,
      ...bindings,
      APP_ENV: "development" as const,
      GOOGLE_CONNECTOR_ORIGIN: "https://twodo.example",
      GMAIL_PUSH_SERVICE_ACCOUNT: sender,
      GMAIL_PUSH_SUBSCRIPTION: "projects/test/subscriptions/2do",
    };
    const start = await app.request(
      "http://localhost/api/connections/gmail/authorize",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(disabled),
      },
      testEnv,
    );
    expect(start.status).toBe(200);
    const consent = new URL((await start.json<{ url: string }>()).url);
    expect(consent.searchParams.get("client_id")).toBe("test-client");
    expect(consent.searchParams.get("code_challenge_method")).toBe("S256");
    expect(consent.searchParams.get("scope")).not.toContain("gmail.send");
    const state = consent.searchParams.get("state")!;
    const callback = "http://localhost/api/connections/gmail/callback?code=fixture&state=" + state;
    expect((await app.request(callback, {}, testEnv)).status).toBe(303);
    expect((await app.request(callback, {}, testEnv)).status).toBe(400);
    const tick = () =>
      runInDurableObject(stub, async (instance) => {
        await (instance as GoogleConnection).alarm();
      });
    await tick();
    expect(await bindings.GMAIL_DIRECTORY.getByName(owner).owner()).toBe(stub.id.toString());
    expect(await stub.status("gmail")).toMatchObject({ mailSuggestions: false });

    const agentPath = "http://localhost/api/connections/gmail/agent";
    const connectSearch = async () => {
      const start = await app.request(agentPath + "/authorize", { method: "POST" }, testEnv);
      expect(start.status).toBe(200);
      const consent = new URL((await start.json<{ url: string }>()).url);
      expect(consent.searchParams.get("client_id")).toBe("test-gmail-agent");
      expect(consent.searchParams.get("redirect_uri")).toBe("https://twodo.example/api/connections/gmail/agent/callback");
      const agentState = consent.searchParams.get("state")!;
      expect((await app.request(callback.replace(state, agentState), {}, testEnv)).status).toBe(400);
      idToken = await sign(owner, "test-gmail-agent");
      const complete = await app.request(agentPath + "/callback?code=fixture&state=" + agentState, {}, testEnv);
      expect(complete.status).toBe(303);
      expect(complete.headers.get("Location")).toBe("https://twodo.example/app/settings?section=agent#connection-gmail-agent");
    };
    await connectSearch();
    const generation = () => runInDurableObject(plannerStub, (_, ctx) =>
      ctx.storage.kv.get<string>("gmail-agent-history-generation"));
    expect(await generation()).toEqual(expect.any(String));
    expect(await agent.gmailAgentStatus()).toMatchObject({ account: owner, configured: true, reconnectRequired: false });
    expect(await bindings.GMAIL_DIRECTORY.getByName(owner).owner()).toBe(stub.id.toString());
    expect((await app.request(agentPath, { method: "DELETE" }, testEnv)).status).toBe(204);
    expect(await generation()).toBeUndefined();
    expect(await agent.gmailAgentStatus()).toMatchObject({ account: null });
    expect(await stub.status("gmail")).toMatchObject({ account: owner });
    expect(await bindings.GMAIL_DIRECTORY.getByName(owner).owner()).toBe(stub.id.toString());
    const body = JSON.stringify({
      subscription: testEnv.GMAIL_PUSH_SUBSCRIPTION,
      message: { data: btoa(JSON.stringify({ emailAddress: owner, historyId: "99999" })) },
    });
    const post = (token: string) =>
      app.request(
        "https://twodo.example/hooks/gmail",
        {
          method: "POST",
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body,
        },
        testEnv,
      );
    expect(
      (await post(await sign("someone@example.com", "https://twodo.example/hooks/gmail"))).status,
    ).toBe(403);
    expect((await post(await sign(sender, "wrong-audience"))).status).toBe(401);
    expect((await post(push)).status).toBe(204);
    await tick();
    expect((await post(push)).status).toBe(204);
    await tick();
    await runInDurableObject(stub, async (_, ctx) => {
      expect(Array.from(ctx.storage.kv.list({ prefix: "received:" }), ([k]) => k)).toEqual([
        "received:one",
        "received:two",
      ]);
      expect(ctx.storage.kv.get<{ cursor: string }>("mail")?.cursor).toBe("101");
      expect(ctx.storage.kv.get<{ token: string }>("grant")?.token).not.toBe("fixture-refresh");
    });
    // Google may rename an email address while keeping the same account subject.
    const renamed = "renamed@example.com";
    const reconnect = async (email: string, sub: string) => {
      idToken = await sign(email, "test-client", sub);
      const begin = await stub.begin(planner, "gmail", disabled);
      if (!begin.url) throw new Error("Expected Google consent");
      return stub.complete(new URL(begin.url).searchParams.get("state")!, "fixture");
    };
    expect(await reconnect(renamed, "another-subject")).toContain("Disconnect");
    expect(await reconnect(renamed, owner)).toBeNull();
    await tick();
    expect(await bindings.GMAIL_DIRECTORY.getByName(owner).owner()).toBeNull();
    expect(await bindings.GMAIL_DIRECTORY.getByName(renamed).owner()).toBe(stub.id.toString());
    expect((await stub.status("gmail")).account).toBe(renamed);
    await runInDurableObject(stub, (_, ctx) => {
      expect(ctx.storage.kv.get("received:one")).toBe(true);
      expect(ctx.storage.kv.get<{ cursor: string }>("mail")?.cursor).toBe("101");
    });

    revoked = true;
    await stub.wake(renamed);
    await tick();
    expect(await stub.status("gmail")).toMatchObject({ reconnectRequired: true });
    expect(await bindings.GMAIL_DIRECTORY.getByName(renamed).owner()).toBeNull();
    const calls = fetchSpy.mock.calls.length;
    await stub.wake(renamed);
    await tick();
    expect(fetchSpy.mock.calls.length).toBe(calls);
    expect(await runInDurableObject(stub, (_, ctx) => ctx.storage.getAlarm())).toBeNull();
    revoked = false;
    expect(await reconnect(renamed, owner)).toBeNull();
    await tick();
    expect(await stub.status("gmail")).toMatchObject({ reconnectRequired: false, error: null });
    expect(await bindings.GMAIL_DIRECTORY.getByName(renamed).owner()).toBe(stub.id.toString());
    await connectSearch();
    const activeSearch = await generation();
    expect(activeSearch).toEqual(expect.any(String));
    await stub.disconnect();
    expect(await generation()).toBe(activeSearch);
    expect(await agent.gmailAgentStatus()).toMatchObject({ account: owner, reconnectRequired: false });
    await agent.disconnect();
    expect(await bindings.GMAIL_DIRECTORY.getByName(owner).owner()).toBeNull();
  } finally {
    fetchSpy.mockRestore();
  }
});

it("re-baselines expired Gmail history and resumes the saved page before draining new history", async () => {
  const expired = new EmailCursorExpired();
  const email: Email = {
    changes: vi
      .fn()
      .mockRejectedValueOnce(expired)
      .mockResolvedValue({ messages: [], cursor: "52" }),
    start: vi.fn(async () => ({ cursor: "50", renewAt: 1000 })),
    renew: vi.fn(async () => 1000),
    inboxSince: vi
      .fn()
      .mockResolvedValueOnce({ messages: [{ id: "a" }], nextPage: "second" })
      .mockResolvedValueOnce({ messages: [{ id: "b" }] }),
    stop: vi.fn(),
  };
  const received = vi.fn(async () => {});
  const first = await readMailPage(
    email,
    "me",
    { cursor: "1", since: 5, renewAt: 999 },
    received,
    100,
  );
  const second = await readMailPage(email, "me", first, received, 101);
  expect(second).toMatchObject({ cursor: "50", recovering: false });
  expect(email.inboxSince).toHaveBeenCalledWith(5, "second");
  expect((await readMailPage(email, "me", second, received, 102)).cursor).toBe("52");
  expect(received.mock.calls).toHaveLength(2);
});
it("routes mailbox notifications only to the installed planner and rejects anonymous controls", async () => {
  const dir = bindings.GMAIL_DIRECTORY.getByName("unique@example.test");
  expect(await dir.claim("first")).toBe(true);
  expect(await dir.claim("second")).toBe(false);
  await dir.release("second");
  expect(await dir.owner()).toBe("first");
  const response = await SELF.fetch("https://app.example/api/connections/google-calendar");
  expect([401, 503]).toContain(response.status);
});

it("imports a recurring occurrence once, moves it, protects source fields, and removes its schedule on cancellation", async () => {
  const planner = bindings.USER_PLANNER.getByName(crypto.randomUUID());
  const event = (fields: EventFields): CalendarEvent => ({
    id: "meeting/instance",
    version: "v",
    fields,
    personal: false,
  });
  const titled = { ...primary, title: "Report due Friday" };
  await planner.importCalendar("account", "scan1", [event(titled)]);
  await planner.importCalendar("account", "scan1", [event(titled)]);
  const list = async () =>
    (
      await (
        await planner.fetch("https://test/api/tasks")
      ).json<{ tasks: ReturnType<typeof task.parse>[] }>()
    ).tasks;
  const [before] = await list();
  expect(before.due).toBeUndefined();
  expect(await list()).toHaveLength(1);
  const edit = await planner.fetch("https://test/api/tasks/" + before.id, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "wrong", revision: before.revision }),
  });
  expect(edit.status).toBe(409);
  await planner.importCalendar("account", "scan2", [
    event({ ...other, title: "Report due Monday" }),
  ]);
  const [moved] = await list();
  expect(moved).toMatchObject({ id: before.id, schedule: other.schedule });
  expect(moved.due).toBeUndefined();
  // Seed a deadline that earlier title extraction could have left on this import.
  await planner.fetch("https://test/api/tasks/" + moved.id, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision: moved.revision, due: { type: "day", date: "2026-12-07" } }),
  });
  expect((await list())[0].due).toEqual({ type: "day", date: "2026-12-07" });
  expect(await planner.finishCalendarImport("account", "scan3")).toBe(false);
  expect(await list()).toMatchObject([{ id: before.id, schedule: null, due: null }]);
  const [canceled] = await list();
  await planner.fetch("https://test/api/tasks/" + canceled.id, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      revision: canceled.revision,
      due: { type: "day", date: "2026-12-07" },
    }),
  });
  expect(await planner.finishCalendarImport("account", "scan4")).toBe(false);
  expect(await list()).toMatchObject([{ id: before.id, schedule: null, due: null }]);
  await planner.importCalendar("account", "scan5", [event(primary)]);
  expect(await list()).toMatchObject([{ id: before.id, schedule: primary.schedule }]);
});
it("merges independent local and remote changes, flags collisions and adopts a retried create", async () => {
  const id = crypto.randomUUID();
  const row: ExportRow = {
    link: {
      taskId: id,
      account: "me",
      remoteId: "remote",
      origin: "planner",
      base: primary,
      conflict: false,
      seen: null,
    },
    task: task.parse({
      id,
      kind: "event",
      title: "Renamed",
      schedule: primary.schedule,
      status: "planned", completed: false,
      parentId: null,
      durationMinutes: null,
      revision: 1,
    }),
  };
  const remote = {
    id: "remote",
    version: "etag",
    personal: true,
    ownerTag: "owner",
    fields: other,
  };
  const api: Calendar = {
    get: vi.fn(async () => remote),
    create: vi.fn(),
    remove: vi.fn(),
    update: vi.fn(),
    destination: vi.fn(),
    occurrences: vi.fn(),
  };
  expect(await reconcileExport(api, "dest", "owner", both, row)).toMatchObject({
    kind: "sync",
    written: true,
    apply: true,
    fields: { title: "Renamed", schedule: other.schedule },
  });
  expect(api.update).toHaveBeenCalledWith("dest", "remote", "etag", {
    title: "Renamed",
    schedule: other.schedule,
  });
  remote.fields = { ...other, title: "Remote rename" };
  expect(await reconcileExport(api, "dest", "owner", both, row)).toEqual({ kind: "conflict" });
  remote.fields = { ...primary, title: "Renamed" };
  row.link.base = null;
  expect(await reconcileExport(api, "dest", "owner", both, row)).toMatchObject({
    kind: "sync",
    written: false,
  });
  expect(api.create).not.toHaveBeenCalled();
});
it("rechecks the local edit during lookup and blocks changes during paired deletion", async () => {
  const planner = bindings.USER_PLANNER.getByName(crypto.randomUUID());
  const origin = "https://test/api/tasks";
  const made = task.parse(
    await (
      await planner.fetch(origin, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "event", ...primary }),
      })
    ).json(),
  );
  const url = origin + "/" + made.id;
  const rename = (revision: number, title: string) =>
    planner.fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision, title }),
    });
  const account = "account";
  expect(await planner.publishCalendar(made.id, account, true)).toBe(true);
  const [{ link }] = await planner.calendarExports(account, "");
  await planner.finishCalendarExport(made.id, link.remoteId, made, {
    kind: "sync",
    fields: primary,
    apply: false,
    written: true,
  });

  const remote: CalendarEvent = {
    id: link.remoteId,
    fields: primary,
    personal: true,
    version: "v1",
    ownerTag: "owner",
  };
  const api: Calendar = {
    get: vi
      .fn()
      .mockImplementationOnce(async () => {
        expect((await rename(made.revision, "Edited during Google lookup")).status).toBe(200);
        return remote;
      })
      .mockResolvedValue(remote),
    create: vi.fn(),
    remove: vi.fn(),
    update: vi.fn(),
    destination: vi.fn(),
    occurrences: vi.fn(),
  };
  const begin = (id: string, remoteId: string, revision: number) =>
    planner.beginCalendarDeletion(id, remoteId, revision);
  expect(await planner.requestCalendarDeletion(made.id, account, made.revision)).toBe(true);
  const [stale] = await planner.calendarExports(account, "");
  const conflict = await reconcileExport(api, "dest", "owner", both, stale, begin);
  expect(conflict).toEqual({ kind: "conflict" });
  expect(api.remove).not.toHaveBeenCalled();
  await planner.finishCalendarExport(made.id, link.remoteId, stale.task, conflict!);

  const current = task.parse(await (await planner.fetch(url)).json());
  expect(current.title).toBe("Edited during Google lookup");
  expect(await planner.requestCalendarDeletion(current.id, account, current.revision)).toBe(true);
  const [fresh] = await planner.calendarExports(account, "");
  vi.mocked(api.remove).mockImplementationOnce(async () => {
    expect((await rename(current.revision, "Edited during Google deletion")).status).toBe(409);
    expect((await planner.fetch(url, { method: "DELETE" })).status).toBe(409);
    throw new Error("Connection lost after remote delete");
  });
  await expect(reconcileExport(api, "dest", "owner", both, fresh, begin)).rejects.toThrow(
    "Connection lost",
  );
  expect(api.remove).toHaveBeenCalledWith("dest", link.remoteId, "v1");
  expect((await rename(current.revision, "Edited before retry")).status).toBe(409);
  vi.mocked(api.get).mockResolvedValueOnce(null);
  const retry = await reconcileExport(api, "dest", "owner", both, fresh, begin);
  expect(retry).toEqual({ kind: "deleted" });
  await planner.finishCalendarExport(current.id, link.remoteId, fresh.task, retry!);
  expect((await planner.fetch(url)).status).toBe(404);
});

it("uses Google SDK requests under workerd for inbox history and multi-day calendar events", async () => {
  const auth = new OAuth2Client({
    transporterOptions: {
      fetchImplementation: async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/history")) {
          expect(url.searchParams.get("startHistoryId")).toBe("10");
          return Response.json({
            historyId: "11",
            history: [{ messagesAdded: [{ message: { id: "mail" } }] }],
          });
        }
        expect(url.searchParams.get("singleEvents")).toBe("true");
        return Response.json({
          items: [
            {
              id: "stay",
              etag: "v",
              summary: "Trip",
              start: { date: "2026-03-07" },
              end: { date: "2026-03-10" },
            },
          ],
        });
      },
    },
  });
  auth.setCredentials({ access_token: "test" });
  expect((await gmailInbox(auth, "topic").changes("10")).messages).toEqual([
    { id: "mail", threadId: undefined },
  ]);
  const { events } = await googleCalendar(auth).occurrences(
    "2026-03-01T00:00:00Z",
    "2026-04-01T00:00:00Z",
  );
  expect(events[0].fields?.schedule).toEqual({
    type: "day",
    date: "2026-03-07",
    endDateExclusive: "2026-03-10",
  });
  expect(googleEvent({ id: "meeting", attendees: [{}] }).personal).toBe(false);
});

it("publishes a selected 2do event, receives a verified calendar notification, and imports a remote edit back into that same event", async () => {
  const planner = bindings.USER_PLANNER.getByName(crypto.randomUUID());
  const stub = bindings.GOOGLE_CONNECTION.getByName("google-calendar/" + planner.id);
  const { seal } = await import("../src/connectors/auth.ts");
  type GoogleEvent = import("@googleapis/calendar").calendar_v3.Schema$Event;
  let published: GoogleEvent | undefined;
  let destination = "destination";
  const channels: { id: string; token: string }[] = [];
  const calls: string[] = [];
  const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    calls.push(method + " " + url.pathname);
    if (url.hostname === "oauth2.googleapis.com")
      return Response.json({ access_token: "access", token_type: "Bearer", expires_in: 3600 });
    if (url.pathname.endsWith("/events/watch")) {
      const channel = JSON.parse(String(init?.body));
      channels.push(channel);
      return Response.json({
        resourceId: "resource",
        expiration: String(Date.now() + 7 * 86_400_000),
      });
    }
    if (url.pathname.endsWith("/calendars/primary/events"))
      return Response.json({
        items: [
          {
            id: "source",
            summary: "Imported",
            etag: "v1",
            start: { date: "2026-11-25" },
            end: { date: "2026-11-26" },
          },
        ],
      });
    if (url.pathname.endsWith("/calendarList")) return Response.json({ items: [] });
    const missing = () =>
      Response.json({ error: { code: 404, message: "missing" } }, { status: 404 });
    if (url.pathname.includes("/calendarList/"))
      return url.pathname.endsWith("/" + destination)
        ? Response.json({ id: destination })
        : missing();
    if (url.pathname.endsWith("/calendars") && method === "POST")
      return Response.json({ id: destination });
    if (url.pathname.endsWith("/" + destination + "/events") && method === "POST") {
      published = { ...JSON.parse(String(init?.body)), etag: "version-1" };
      return Response.json(published);
    }
    if (url.pathname.includes("/events/")) {
      if (
        !url.pathname.includes("/" + destination + "/events/") ||
        !published ||
        !url.pathname.endsWith("/" + published.id)
      )
        return missing();
      if (method === "DELETE") {
        expect(new Headers(init?.headers).get("If-Match")).toBe(published.etag);
        published = undefined;
        return new Response(null, { status: 204 });
      }
      if (method === "PATCH") {
        expect(new Headers(init?.headers).get("If-Match")).toBe(published.etag);
        published = { ...published, ...JSON.parse(String(init?.body)), etag: "version-3" };
      }
      return Response.json(published);
    }
    if (url.pathname.endsWith("/channels/stop")) return new Response(null, { status: 204 });
    throw new Error("Unmatched Google fixture " + url.pathname);
  });
  const tick = () =>
    runInDurableObject(stub, async (instance) => {
      await (instance as GoogleConnection).alarm();
    });
  const until = async (complete: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 12; i++) {
      await tick();
      const status = await stub.status("google-calendar");
      expect(status.error).toBeNull();
      if (await complete()) return;
    }
    throw new Error("Calendar sync did not converge: " + calls.join(", "));
  };
  try {
    await runInDurableObject(stub, async (_, ctx) => {
      ctx.storage.kv.put("grant", {
        planner: planner.id.toString(),
        kind: "google-calendar",
        sub: "sub",
        email: "calendar@example.com",
        options: both,
        permissions: scopes("google-calendar", both),
        installed: Date.now(),
        token: await seal(
          "refresh",
          "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
          stub.id.toString(),
        ),
      });
    });
    const make = async (title: string) =>
      task.parse(
        await (
          await planner.fetch("https://test/api/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "event", ...primary, title }),
          })
        ).json(),
      );
    const local = await make("Publish this");
    const privateEvent = await make("Keep local");
    expect(await stub.link(local.id, true)).toBe(true);
    await until(() => published?.summary === local.title);
    expect(published?.summary).toBe(local.title);
    expect(await planner.calendarLinkStatus(privateEvent.id)).toBe("unlinked");
    expect(
      calls.filter((c) => c === "POST /calendar/v3/calendars/destination/events"),
    ).toHaveLength(1);
    expect(channels.length).toBeGreaterThan(0);
    const notify = (token: string) =>
      SELF.fetch("https://twodo.example/hooks/google-calendar", {
        method: "POST",
        headers: {
          "X-Goog-Channel-Token": token,
          "X-Goog-Channel-ID": channels[0].id,
          "X-Goog-Resource-ID": "resource",
        },
      });
    expect((await notify(stub.id.toString() + "." + crypto.randomUUID())).status).toBe(403);
    expect((await notify(channels[0].token)).status).toBe(204);
    published = { ...published, summary: "Rescheduled in Google", etag: "version-2" };
    await until(
      async () =>
        task.parse(await (await planner.fetch("https://test/api/tasks/" + local.id)).json())
          .title === "Rescheduled in Google",
    );
    const updated = task.parse(
      await (await planner.fetch("https://test/api/tasks/" + local.id)).json(),
    );
    expect(updated.title).toBe("Rescheduled in Google");
    await planner.fetch("https://test/api/tasks/" + local.id, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: updated.revision, title: "Edited in 2do" }),
    });
    await until(() => published?.summary === "Edited in 2do");
    expect(published.summary).toBe("Edited in 2do");
    const localUrl = "https://test/api/tasks/" + local.id;
    const latest = task.parse(await (await planner.fetch(localUrl)).json());
    expect(await stub.deleteEvent(local.id, latest.revision - 1)).toBe(false);
    expect(await stub.deleteEvent(local.id, latest.revision)).toBe(true);
    await until(async () => (await planner.fetch(localUrl)).status === 404);
    expect(published).toBeUndefined();
    expect((await planner.fetch("https://test/api/tasks/" + privateEvent.id)).status).toBe(200);
    expect(await stub.link(privateEvent.id, true)).toBe(true);
    await until(() => published?.summary === privateEvent.title);
    destination = "replacement";
    published = undefined;
    const next = await make("Export after calendar removal");
    expect(await stub.link(next.id, true)).toBe(true);
    await until(
      async () =>
        published?.summary === next.title &&
        (await planner.calendarLinkStatus(privateEvent.id)) === "unlinked",
    );
    expect(calls).toContain("POST /calendar/v3/calendars/replacement/events");
    expect((await planner.fetch("https://test/api/tasks/" + privateEvent.id)).status).toBe(200);
    expect(await stub.options(disabled)).toBe(true);
    await tick();
    const count = calls.length;
    await tick();
    expect(calls).toHaveLength(count);
    await stub.disconnect();
  } finally {
    transport.mockRestore();
  }
});

it("validates Google readiness and gives the deployed hostname precedence over legacy secrets", () => {
  const configured = {
    GOOGLE_CLIENT_ID: "client",
    GOOGLE_CLIENT_SECRET: "secret",
    GOOGLE_TOKEN_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    GOOGLE_CONNECTOR_ORIGIN: "http://localhost:5173",
  };
  expect(configurationIssue(configured, "google-health")).toBeNull();
  expect(configurationIssue(configured, "gmail")).toContain("GMAIL_PUBSUB_TOPIC");
  for (const origin of [
    "not a URL",
    "http://example.test",
    "https://example.test/",
    "https://example.test/path",
  ])
    expect(
      configurationIssue({ ...configured, GOOGLE_CONNECTOR_ORIGIN: origin }, "google-health"),
    ).toContain("ORIGIN");
  for (const key of ["AA==", "x".repeat(44), "@".repeat(44)])
    expect(configurationIssue({ ...configured, GOOGLE_TOKEN_KEY: key }, "google-health")).toContain(
      "GOOGLE_TOKEN_KEY",
    );
  expect(connectorOrigin({ ...configured, PLANNER_HOSTNAME: "planner.example.test" })).toBe(
    "https://planner.example.test",
  );
  expect(
    connectorOrigin({ ...configured, PLANNER_HOSTNAME: "planner.example.test/path" }),
  ).toBeUndefined();
});

it("commits Gmail history despite failed inference and gives other queued messages a turn", async () => {
  const connection = bindings.GOOGLE_CONNECTION.getByName(crypto.randomUUID());
  const planner = bindings.USER_PLANNER.idFromName("mail-suggestion-test").toString();
  const now = Date.now();
  await runInDurableObject(connection, async (_, ctx) => {
    ctx.storage.kv.put("grant", {
      kind: "gmail",
      sub: "account",
      email: "isolated@example.test",
      planner,
      permissions: scopes("gmail", disabled),
      options: disabled,
      installed: now,
      mailSuggestionsSince: now,
      token: await seal(
        "fixture",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        connection.id.toString(),
      ),
    });
    ctx.storage.kv.put("mail", { cursor: "10", since: now, renewAt: now + 86_400_000 });
  });
  const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host === "oauth2.googleapis.com")
      return Response.json({ access_token: "fixture", expires_in: 3600, token_type: "Bearer" });
    if (url.pathname.endsWith("/history"))
      return Response.json({
        historyId: "11",
        history: [
          {
            messagesAdded: [
              { message: { id: "a", labelIds: ["INBOX"] } },
              { message: { id: "b", labelIds: ["INBOX"] } },
            ],
          },
        ],
      });
    throw new Error("Unexpected fixture request");
  });
  try {
    await runInDurableObject(connection, async (instance, ctx) => {
      await (instance as GoogleConnection).alarm();
      await ctx.storage.deleteAlarm();
      expect(ctx.storage.kv.get<{ cursor: string }>("mail")?.cursor).toBe("11");
      expect(ctx.storage.kv.get("received:a")).toBe(true);
      expect(ctx.storage.kv.get("received:b")).toBe(true);
      // The fixture has no verified route/metadata response. Outbox failure must not roll back intake.
      expect(
        ctx.storage.sql.exec("SELECT id, attempts FROM gmail_suggestion_job ORDER BY id").toArray(),
      ).toEqual([
        { id: "a", attempts: 1 },
        { id: "b", attempts: 0 },
      ]);
      const jobs = new MailSuggestions(ctx.storage.sql);
      const processed: string[] = [];
      await jobs.processOne(Date.now(), async (message) => {
        processed.push(message.id);
      });
      expect(processed).toEqual(["b"]);
      await jobs.processOne(Date.now() + 60_000, async (message) => {
        processed.push(message.id);
      });
      expect(processed).toEqual(["b", "a"]);
      expect(jobs.nextDue()).toBeUndefined();
      jobs.enqueue({ id: "c" }, now);
    });
    await connection.setMailSuggestions(false);
    expect(
      await runInDurableObject(connection, (_, ctx) =>
        ctx.storage.sql.exec("SELECT id FROM gmail_suggestion_job").toArray(),
      ),
    ).toEqual([]);
  } finally {
    transport.mockRestore();
  }
});

it("detaches deadlineEventId dependents when an imported Google event disappears (H5)", async () => {
  const planner = bindings.USER_PLANNER.getByName(crypto.randomUUID());
  await planner.importCalendar("sub-h5", "scan-1", [
    {
      id: "google-deadline-evt",
      version: "v1",
      personal: false,
      fields: { title: "Submission window", schedule: { type: "day", date: "2026-12-10" } },
    },
  ]);
  const list = await (await planner.fetch("https://test/api/tasks")).json<{
    tasks: { id: string; title: string; revision: number }[];
  }>();
  const imported = list.tasks.find((t) => t.title === "Submission window")!;
  expect(imported).toBeTruthy();

  // Promote imported event to have a due date, then link a task's deadlineEventId to it.
  const promoted = await (
    await planner.fetch("https://test/api/tasks/" + imported.id, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: imported.revision, due: { type: "day", date: "2026-12-10" } }),
    })
  ).json<{ id: string; revision: number }>();
  expect(promoted.id).toBe(imported.id);
  const dep = await (
    await planner.fetch("https://test/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Write report", deadlineEventId: imported.id }),
    })
  ).json<{ id: string; deadlineEventId: string | null; due: { type: string; date: string } | null }>();
  expect(dep.deadlineEventId).toBe(imported.id);
  expect(dep.due).toEqual({ type: "day", date: "2026-12-10" });

  // Scan-2 omits google-deadline-evt: finishCalendarImport must detach dep without 409 and preserve dep.due.
  expect(await planner.finishCalendarImport("sub-h5", "scan-2")).toBe(false);
  const depAfter = await (await planner.fetch("https://test/api/tasks/" + dep.id)).json<{
    deadlineEventId: string | null;
    due: { type: string; date: string } | null;
  }>();
  expect(depAfter.deadlineEventId).toBeNull();
  expect(depAfter.due).toEqual({ type: "day", date: "2026-12-10" });
  const importedAfter = await (await planner.fetch("https://test/api/tasks/" + imported.id)).json<{
    schedule: unknown;
    due: unknown;
  }>();
  expect(importedAfter.schedule).toBeNull();
  expect(importedAfter.due).toBeNull();
});

it("releases calendar deletion locks on invalid_grant, resets cachedAuth on re-auth, and skips calendarList without scope (H6-H8)", async () => {
  const planner = bindings.USER_PLANNER.getByName(crypto.randomUUID());
  const stub = bindings.GOOGLE_CONNECTION.getByName("google-calendar/" + planner.id.toString());
  const event = task.parse(
    await (
      await planner.fetch("https://test/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "event", ...primary }),
      })
    ).json(),
  );
  const token = await seal("refresh-h6", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", stub.id.toString());
  await runInDurableObject(stub, (_, ctx) => {
    ctx.storage.kv.put("grant", {
      planner: planner.id.toString(),
      kind: "google-calendar",
      sub: "sub-h6",
      email: "cal@example.test",
      generation: "gen-1",
      options: both,
      permissions: scopes("google-calendar", both),
      destination: "dest-cal",
      installed: Date.now(),
      token,
    });
  });
  let calendarListCalled = false;
  let tokenExchanges = 0;
  let mode: "export" | "revoke" | "import-only" = "export";
  let published: { id: string; summary: string; etag: string } | undefined;
  const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (url.host === "oauth2.googleapis.com") {
      tokenExchanges++;
      if (mode === "revoke")
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({
        access_token: "token-" + tokenExchanges,
        expires_in: 3600,
        token_type: "Bearer",
      });
    }
    if (url.pathname.includes("/calendarList/")) {
      if (mode === "export") return Response.json({ id: "dest-cal" });
      calendarListCalled = true;
      return Response.json({ error: { code: 403, message: "insufficient scope" } }, { status: 403 });
    }
    if (url.pathname.endsWith("/events/watch"))
      return Response.json({ resourceId: "res-1", expiration: String(Date.now() + 86_400_000) });
    if (url.pathname.endsWith("/primary/events"))
      return Response.json({ items: [] });
    if (url.pathname.endsWith("/dest-cal/events") && method === "POST") {
      published = { ...JSON.parse(String(init?.body)), etag: "v1" };
      return Response.json(published);
    }
    if (url.pathname.includes("/dest-cal/events/"))
      return Response.json({ error: { code: 404, message: "gone" } }, { status: 404 });
    return Response.json({});
  });
  try {
    expect(await stub.link(event.id, true)).toBe(true);
    for (let i = 0; i < 6 && !published; i++) {
      await runInDurableObject(stub, async (instance, ctx) => {
        await (instance as GoogleConnection).alarm();
        await ctx.storage.deleteAlarm();
      });
    }
    expect(published).toBeTruthy();

    // Queue and begin deletion (locks task edits with 409), then simulate revoked Google refresh token.
    const latest = task.parse(await (await planner.fetch("https://test/api/tasks/" + event.id)).json());
    expect(await stub.deleteEvent(event.id, latest.revision)).toBe(true);
    expect(await planner.beginCalendarDeletion(event.id, published!.id, latest.revision)).toBe(true);
    expect(
      (
        await planner.fetch("https://test/api/tasks/" + event.id, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ revision: latest.revision, title: "Locked" }),
        })
      ).status,
    ).toBe(409);

    // H6: invalid_grant must cancel deletion locks so the task can be edited again.
    mode = "revoke";
    await runInDurableObject(stub, async (instance, ctx) => {
      // Force a fresh import request & refresh token exchange.
      ctx.storage.kv.delete("scan");
      (instance as unknown as { cachedAuth?: unknown }).cachedAuth = undefined;
      await (instance as GoogleConnection).alarm();
      await ctx.storage.deleteAlarm();
    });
    expect((await stub.status("google-calendar")).reconnectRequired).toBe(true);
    const patched = await planner.fetch("https://test/api/tasks/" + event.id, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: latest.revision, title: "Editable again" }),
    });
    expect(patched.status).toBe(200);

    // H7 & H8: Re-auth with import-only scopes (same sealed refresh token, new generation, destination preserved).
    mode = "import-only";
    const importOnly = { importEvents: true, exportEvents: false };
    await runInDurableObject(stub, (_, ctx) => {
      ctx.storage.kv.put("grant", {
        planner: planner.id.toString(),
        kind: "google-calendar",
        sub: "sub-h6",
        email: "cal@example.test",
        generation: "gen-2",
        options: importOnly,
        permissions: scopes("google-calendar", importOnly),
        destination: "dest-cal",
        installed: Date.now(),
        token,
      });
    });
    const beforeExchanges = tokenExchanges;
    for (let i = 0; i < 4; i++) {
      await runInDurableObject(stub, async (instance, ctx) => {
        await (instance as GoogleConnection).alarm();
        await ctx.storage.deleteAlarm();
      });
    }
    expect(calendarListCalled).toBe(false);
    expect(tokenExchanges).toBeGreaterThan(beforeExchanges);
    expect((await stub.status("google-calendar")).error).toBeNull();

    // H7: Changing generation with the same sealed token must invalidate cachedAuth and fetch a fresh token.
    const countAfterGen2 = tokenExchanges;
    await runInDurableObject(stub, async (instance, ctx) => {
      const current = ctx.storage.kv.get<Record<string, unknown>>("grant")!;
      ctx.storage.kv.put("grant", { ...current, generation: "gen-3" });
      ctx.storage.kv.delete("scan");
      await (instance as GoogleConnection).alarm();
      await ctx.storage.deleteAlarm();
    });
    expect(tokenExchanges).toBeGreaterThan(countAfterGen2);
  } finally {
    transport.mockRestore();
  }
});

it("returns null on 404 in gmailInbox.currentText and caps MailSuggestions retries (H9)", async () => {
  const auth = new OAuth2Client({
    transporterOptions: { fetchImplementation: (url, init) => fetch(url, init) },
  });
  auth.setCredentials({ access_token: "test-token", expiry_date: Date.now() + 3_600_000 });
  const transport = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ error: { code: 404, message: "not found" } }, { status: 404 }),
  );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await gmailInbox(auth, "projects/p/topics/t").currentText!("deleted-msg")).toBeNull();
    const connection = bindings.GOOGLE_CONNECTION.getByName(crypto.randomUUID());
    await runInDurableObject(connection, async (_, ctx) => {
      const jobs = new MailSuggestions(ctx.storage.sql);
      jobs.enqueue({ id: "bad-msg" }, 0);
      for (let i = 0; i < 8; i++) {
        ctx.storage.sql.exec("UPDATE gmail_suggestion_job SET due = 0 WHERE id = 'bad-msg'");
        await jobs.processOne(1000, async () => {
          throw new Error("permanent failure");
        });
      }
      expect(jobs.nextDue()).toBeUndefined();
      expect(ctx.storage.sql.exec("SELECT id FROM gmail_suggestion_job").toArray()).toEqual([]);
    });
  } finally {
    warn.mockRestore();
    transport.mockRestore();
  }
});

it("verifies signed watch tokens at the edge, surfaces invalid_grant in watches/readArrival, separates INBOX removal from oversized bodies, and enforces integer revision on deletePublishedEvent (M3, M12, M14, M16)", async () => {
  // M3: unsigned or forged X-Goog-Channel-Token is rejected at the Worker edge with 403.
  const unusedId = bindings.GOOGLE_CONNECTION.idFromName("forged-watch-" + crypto.randomUUID()).toString();
  for (const token of [`${unusedId}.secret`, `${unusedId}.secret.deadbeef`, "bad-token"]) {
    const res = await SELF.fetch("https://twodo.example/hooks/google-calendar", {
      method: "POST",
      headers: {
        "X-Goog-Channel-Token": token,
        "X-Goog-Channel-ID": "chan-1",
        "X-Goog-Resource-ID": "res-1",
      },
    });
    expect(res.status).toBe(403);
  }

  // M12 (CalendarWatches): invalid_grant propagates instead of being cached into a 1h watchRetry.
  const watchStub = bindings.GOOGLE_CONNECTION.getByName(crypto.randomUUID());
  await runInDurableObject(watchStub, async (_, ctx) => {
    const watches = new CalendarWatches(ctx.storage.kv, watchStub.id.toString(), "key");
    const grantError = Object.assign(new Error("revoked"), {
      response: { data: { error: "invalid_grant" } },
    });
    await expect(
      watches.refresh(
        {
          subscribe: async () => {
            throw grantError;
          },
          stop: async () => {},
        },
        "https://twodo.example/hooks/google-calendar",
        ["primary"],
      ),
    ).rejects.toThrow("revoked");
    expect(ctx.storage.kv.get("watchRetry:primary")).toBeUndefined();
  });

  // M12 (readArrival): invalid_grant persists reconnectRequired=true and returns null.
  const mailStub = bindings.GOOGLE_CONNECTION.getByName(crypto.randomUUID());
  const planner = bindings.USER_PLANNER.getByName(crypto.randomUUID());
  const sealed = await seal(
    "revoked-refresh",
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    mailStub.id.toString(),
  );
  const mailSince = Date.now();
  await runInDurableObject(mailStub, (_, ctx) => {
    ctx.storage.kv.put("grant", {
      kind: "gmail",
      sub: "sub-m12",
      email: "revoked@example.test",
      planner: planner.id.toString(),
      permissions: scopes("gmail", disabled),
      options: disabled,
      installed: mailSince,
      mailSuggestionsSince: mailSince,
      token: sealed,
    });
    ctx.storage.kv.put("received:msg-1", true);
  });
  const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host === "oauth2.googleapis.com")
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    if (url.pathname.endsWith("/messages/archived-msg"))
      return Response.json({ id: "archived-msg", labelIds: ["TRASH"], sizeEstimate: 100 });
    if (url.pathname.endsWith("/messages/huge-msg"))
      return Response.json({ id: "huge-msg", labelIds: ["INBOX"], sizeEstimate: 2_000_000 });
    return Response.json({});
  });
  try {
    expect(
      await mailStub.readArrival(planner.id.toString(), { messageId: "msg-1", since: mailSince }, "body"),
    ).toBeNull();
    expect((await mailStub.status("gmail")).reconnectRequired).toBe(true);

    // M14: gmailInbox.currentText distinguishes non-INBOX (null) from oversized INBOX ("").
    const auth = new OAuth2Client({
      transporterOptions: { fetchImplementation: (url, init) => fetch(url, init) },
    });
    auth.setCredentials({ access_token: "ok", expiry_date: Date.now() + 3_600_000 });
    const inbox = gmailInbox(auth, "projects/p/topics/t");
    expect(await inbox.currentText!("archived-msg")).toBeNull();
    expect(await inbox.currentText!("huge-msg")).toBe("");
  } finally {
    transport.mockRestore();
  }

  // M16: deletePublishedEvent query rejects missing/empty/null revision and coerces digits to integer.
  const querySchema = connectionOperations.deleteEvent.request.query;
  expect(querySchema.safeParse({}).success).toBe(false);
  expect(querySchema.safeParse({ revision: "" }).success).toBe(false);
  expect(querySchema.safeParse({ revision: null }).success).toBe(false);
  expect(querySchema.safeParse({ revision: "abc" }).success).toBe(false);
  expect(querySchema.safeParse({ revision: "3" })).toEqual({ success: true, data: { revision: 3 } });
  const deleteTool = mcpTools.find((t) => t.name === "deletePublishedEvent");
  expect(deleteTool?.inputSchema).toMatchObject({
    required: expect.arrayContaining(["id", "revision"]),
    properties: { revision: { type: "integer", minimum: 0 } },
  });
});

it("prunes expired connector KV retention entries and handles OAuth token failures / declined callbacks cleanly (L1, L9)", async () => {
  const planner = bindings.USER_PLANNER.getByName("dev:local");
  const stub = bindings.GOOGLE_CONNECTION.getByName("google-calendar/" + planner.id.toString());
  const now = Date.now();

  // L1: Expired tracked KV entries are pruned while unexpired ones remain.
  await runInDurableObject(stub, (instance, ctx) => {
    const conn = instance as GoogleConnection;
    ctx.storage.kv.put("received:old", true);
    ctx.storage.kv.put("received:fresh", true);
    conn.pruneRetention(now); // ensures table exists
    ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO connector_kv_ttl(key,expires) VALUES('received:old',?),('received:fresh',?)",
      now - 1000,
      now + 86_400_000,
    );
    expect(conn.pruneRetention(now)).toBe(1);
    expect(ctx.storage.kv.get("received:old")).toBeUndefined();
    expect(ctx.storage.kv.get("received:fresh")).toBe(true);
  });

  // L9: Declining OAuth consent returns 400 and deletes pending state; token exchange errors return an error string instead of 500.
  const begin = await stub.begin(planner.id.toString(), "google-calendar", both);
  if (!begin.url) throw new Error("Expected auth URL");
  const state = new URL(begin.url).searchParams.get("state")!;
  const declined = await app.request(
    `http://localhost/api/connections/google-calendar/callback?state=${encodeURIComponent(state)}&error=access_denied`,
    {},
    { ...env, ...bindings, APP_ENV: "development" as const },
  );
  expect(declined.status).toBe(400);
  expect(await runInDurableObject(stub, (_, ctx) => ctx.storage.kv.get("pending"))).toBeUndefined();

  const retryBegin = await stub.begin(planner.id.toString(), "google-calendar", both);
  if (!retryBegin.url) throw new Error("Expected retry auth URL");
  const retryState = new URL(retryBegin.url).searchParams.get("state")!;
  const transport = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    Response.json({ error: "invalid_grant", error_description: "Malformed auth code" }, { status: 400 }),
  );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const error = await stub.complete(retryState, "bad-code");
    expect(error).toContain("Could not verify Google authorization");
  } finally {
    warn.mockRestore();
    transport.mockRestore();
  }
});

it("reinitializes the mail retention table after disconnecting in the same isolate", async () => {
  const stub = bindings.GOOGLE_CONNECTION.getByName("retention/" + crypto.randomUUID());
  await runInDurableObject(stub, async (connection) => {
    expect(connection.pruneRetention()).toBe(0);
    await connection.disconnect();
    expect(connection.pruneRetention()).toBe(0);
  });
});
