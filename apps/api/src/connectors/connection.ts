import { RecoveryStore, sleepScope, vitalsScope } from "./recovery.ts";
import { defaultHealthOptions, recoveryRange, type HealthOptions } from "../interfaces/connectors.ts";
import { googleHealth } from "./google-health.ts";
import { importWorkoutPage, resetWorkoutScan } from "./workout-intake.ts";
import { MailSuggestions } from "./mail-suggestions.ts";
import { gmailSource } from "./mail-candidate.ts";
import { triageMail } from "./mail-triage.ts";
import {requestedMail,searchGoogleMail,type MailCursor,type MailSearchScope} from "./gmail-history.ts";
import { stableInboxKey } from "../core/agent-keys.ts";
import type { ReviewedConnectorCommand } from "./inbox-actions.ts";
import { CalendarWatches } from "./calendar-watches.ts";
import { DurableObject } from "cloudflare:workers";
import { CalendarDestinationMissing } from "../interfaces/connectors.ts";
import type {
  Calendar,
  ConnectorKind,
  Directions,
  Email,
  EmailReceiver,
} from "../interfaces/connectors.ts";
import {
  configurationIssue,
  connectorOrigin,
  gmailAgentConfigurationIssue,
  invalidGoogleGrant,
  consent,
  oauth,
  scopes,
  seal,
  unseal,
  verifiedGoogleIdentity,
  type GoogleSecrets,
} from "./auth.ts";
import { gmailInbox, googleCalendar, httpStatus } from "./google.ts";
import { readMailPage, type MailProgress } from "./mail-intake.ts";
import { reconcileExport } from "../core/calendar-sync.ts";
import type { UserPlanner } from "../user-planner.ts";

export type ConnectorEnv = GoogleSecrets & {
  AI?: Ai;
  USER_PLANNER: DurableObjectNamespace<UserPlanner>;
  GOOGLE_CONNECTION: DurableObjectNamespace<GoogleConnection>;
  GMAIL_DIRECTORY: DurableObjectNamespace<GmailDirectory>;
};
const disabled = { importEvents: false, exportEvents: false };
const minute = 60_000;
const day = 86_400_000;
const healthPlannerTracking = "health-planner-tracking";

function grantedHealth(requested: HealthOptions, permissions: string[]): HealthOptions {
  const recovery = requested.recovery && permissions.some(s => s === sleepScope || s === vitalsScope);
  const activity = scopes("google-health", disabled).every(s => permissions.includes(s));
  return {
    recovery,
    chatRecovery: recovery && requested.chatRecovery,
    trackWorkouts: activity && requested.trackWorkouts,
  };
}

interface Pending {
  state: string;
  codeVerifier: string;
  expires: number;
  planner: string;
  kind: ConnectorKind;
  options: Directions;
  health?: HealthOptions;
  agentClient?: string;
  agentSearch?: true;
}
interface Grant {
  kind: ConnectorKind;
  planner: string;
  email: string;
  sub: string;
  token: string;
  permissions: string[];
  options: Directions;
  installed: number;
  generation?: string;
  mailSuggestionsSince?: number;
  health?: HealthOptions;
  trackSince?: number;
  agentClient?: string;
  agentSearch?: true;
  destination?: string;
  lastSync?: number;
  error?: string;
  failures?: number;
  retryAt?: number;
  reconnectRequired?: boolean;
}
type Scan = {
  id: string;
  start: string;
  end: string;
  page?: string;
  stage: "import" | "sweep" | "export";
  after: string;
};
export class GmailDirectory extends DurableObject {
  claim(connection: string) {
    const owner = this.owner();
    if (owner && owner !== connection) return false;
    this.ctx.storage.kv.put("owner", connection);
    return true;
  }
  owner() {
    return this.ctx.storage.kv.get<string>("owner") ?? null;
  }
  release(connection: string) {
    if (this.owner() === connection) this.ctx.storage.kv.delete("owner");
  }
}

export class GoogleConnection extends DurableObject<ConnectorEnv> {
  private get kv() {
    return this.ctx.storage.kv;
  }
  private get id() {
    return this.ctx.id.toString();
  }
  private grant() {
    const grant = this.kv.get<Grant>("grant");
    if (grant?.kind !== "google-health") return grant;
    // Existing grants may have recorded requested options after only partial consent.
    const health = grantedHealth(grant.health ?? defaultHealthOptions, grant.permissions);
    return { ...grant, health, trackSince: health.trackWorkouts ? grant.trackSince : undefined };
  }
  private readonly watches = new CalendarWatches(this.ctx.storage.kv, this.ctx.id.toString());
  private tail: Promise<unknown> = Promise.resolve();
  // Serialize provider state changes for this connection only. Webhook admission is independent.
  private run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.tail.then(job, job);
    this.tail = next.catch(() => {});
    return next;
  }
  status(kind: ConnectorKind) {
    const grant = this.grant();
    const issue = configurationIssue(this.env, kind);
    return {
      configured: issue === null,
      reconnectRequired: grant?.reconnectRequired ?? false,
      account: grant?.email ?? null,
      directions: grant?.options ?? disabled,
      ...(kind === "gmail" && { mailSuggestions: grant?.mailSuggestionsSince !== undefined }),
      ...(kind === "google-health" && {health:grant?.health ?? defaultHealthOptions}),
      lastSync: grant?.lastSync ?? null,
      error: issue ?? grant?.error ?? null,
    };
  }
  gmailAgentStatus() {
    const grant = this.grant();
    const issue = gmailAgentConfigurationIssue(this.env);
    const reconnectRequired = !!grant &&
      (grant.reconnectRequired === true || grant.agentClient !== this.env.GMAIL_AGENT_CLIENT_ID);
    return { configured: issue === null, account: grant?.email ?? null, reconnectRequired,
      error: issue ?? grant?.error ?? (reconnectRequired ? "Reconnect Gmail search." : null) };
  }
  beginGmailAgent(planner: string) {
    return this.begin(planner, "gmail", disabled, undefined, true);
  }
  begin(planner: string, kind: ConnectorKind, options: Directions, healthOptions?: HealthOptions, agentSearch = false) {
    return this.run(async () => {
      if (this.kv.get("closing"))
        return { error: "Disconnect is still completing.", status: 409 } as const;
      const issue = agentSearch ? gmailAgentConfigurationIssue(this.env) : configurationIssue(this.env, kind);
      if (issue) return { error: issue, status: 503 } as const;
      const agentClient = agentSearch ? this.env.GMAIL_AGENT_CLIENT_ID : undefined;
      const health =
        kind === "google-health"
          ? (healthOptions ?? this.grant()?.health ?? defaultHealthOptions)
          : undefined;
      const requested = scopes(kind, options);
      if (health?.recovery) requested.push(sleepScope, vitalsScope);
      const { state, codeVerifier, url } = await consent(
        oauth(this.env, kind, agentClient, agentSearch),
        requested,
      );
      this.kv.put("pending", {
        state,
        codeVerifier,
        expires: Date.now() + 10 * minute,
        planner,
        kind,
        options,
        health,
        agentClient,
        ...(agentSearch && { agentSearch: true as const }),
      } satisfies Pending);
      return { url } as const;
    });
  }
  complete(state: string, code: string, agentSearch = false) {
    return this.run(async () => {
      const p = this.kv.get<Pending>("pending");
      if (!p || p.state !== state || p.expires < Date.now() || !!p.agentSearch !== agentSearch)
        return "Invalid or expired consent. Start again in Settings.";
      this.kv.delete("pending");
      const client = oauth(this.env, p.kind, p.agentClient, agentSearch);
      const { tokens } = await client.getToken({ code, codeVerifier: p.codeVerifier });
      const identity = await verifiedGoogleIdentity(
        tokens.id_token ?? "",
        p.agentClient ?? this.env.GOOGLE_CLIENT_ID!,
      );
      const previous = this.grant();
      if (previous && previous.sub !== identity.sub)
        return "Disconnect the current account before choosing another.";
      const permissions = (tokens.scope ?? "").split(" ");
      const health = p.kind === "google-health"
        ? grantedHealth(p.health ?? defaultHealthOptions, permissions)
        : undefined;
      if (!health?.recovery && !scopes(p.kind, p.options).every(s => permissions.includes(s)))
        return "The selected feature permissions were not granted.";
      const token = tokens.refresh_token
        ? await seal(tokens.refresh_token, this.env.GOOGLE_TOKEN_KEY!, this.id)
        : previous?.reconnectRequired || previous?.agentClient !== p.agentClient
          ? undefined
          : previous?.token;
      if (!token) return "Offline access was not granted. Reconnect Google.";
      const grant: Grant = {
        ...previous,
        kind: p.kind,
        planner: p.planner,
        email: identity.email,
        sub: identity.sub,
        installed: previous?.installed ?? Date.now(),
        generation: crypto.randomUUID(),
        token,
        permissions,
        agentClient:p.agentClient, health,
        ...(agentSearch && { agentSearch: true as const }),
        trackSince:health?.trackWorkouts ? previous?.trackSince ?? Date.now() : undefined,
        mailSuggestionsSince: previous?.reconnectRequired && previous.mailSuggestionsSince !== undefined
          ? Date.now()
          : previous?.mailSuggestionsSince,
        options: p.kind === "google-calendar" ? p.options : disabled,
        error: undefined,
        failures: 0,
        reconnectRequired: false,
        retryAt: undefined,
      };
      if (agentSearch) {
        await this.ctx.storage.transaction(async (tx) => {
          this.kv.put("grant", grant);
          await tx.setAlarm(Date.now());
        });
        await this.syncGmailAgentGrant(grant);
        return null;
      }
      if (previous?.options.exportEvents && !grant.options.exportEvents)
        await this.cancelDeletions(grant);
      // Persist setup intent before the cross-object mailbox claim. On a crash the alarm retries it.
      await this.ctx.storage.transaction(async (tx) => {
        if (grant.kind === "gmail") {
          if (previous && previous.email !== grant.email) {
            this.kv.put("release-mailbox:" + previous.email, previous.email);
            const mail = this.kv.get<MailProgress>("mail");
            if (mail) this.kv.put("mail", { ...mail, renewAt: 0 });
          }
          this.kv.delete("mail-next-read");
        }
        if (health) {
          this.kv.delete(healthPlannerTracking);
          this.recovery().restrict(health.recovery ? permissions : []);
        }
        this.kv.put("grant", grant);
        this.kv.delete("scan");
        resetWorkoutScan(this.kv);
        await tx.setAlarm(Date.now());
      });
      if(grant.kind==="gmail") await this.plannerFor(grant).setMailConsent(grant.mailSuggestionsSince ?? null);
      if (grant.kind === "google-health") await this.syncWorkoutTracking(grant);
      await this.reportExportPermission(grant, grant.options.exportEvents);
      return null;
    });
  }
  private cachedAuth?: { token: string; client: ReturnType<typeof oauth> };
  private async auth(g: Grant) {
    if (this.cachedAuth?.token === g.token) return this.cachedAuth.client;
    const client = oauth(this.env, g.kind, g.agentClient, g.agentSearch);
    client.setCredentials({
      refresh_token: await unseal(g.token, this.env.GOOGLE_TOKEN_KEY!, this.id),
    });
    this.cachedAuth = { token: g.token, client };
    return client;
  }
  private async reportExportPermission(g: Grant, enabled: boolean) {
    if (g.kind === "google-calendar")
      await this.env.USER_PLANNER.get(
        this.env.USER_PLANNER.idFromString(g.planner),
      ).setCalendarExportEnabled(g.sub, enabled);
  }
  private cancelDeletions(g: Grant) {
    return this.env.USER_PLANNER.get(
      this.env.USER_PLANNER.idFromString(g.planner),
    ).cancelCalendarDeletions(g.sub);
  }
  private recovery() {
    return new RecoveryStore(this.ctx.storage);
  }
  private async syncWorkoutTracking(grant: Grant) {
    const since = grant.trackSince ?? null;
    const confirmed = this.kv.get<{ account: string; since: number | null }>(healthPlannerTracking);
    if (confirmed?.account === grant.sub && confirmed.since === since) return;
    await this.plannerFor(grant).setWorkoutTracking(grant.sub, since);
    // The grant and its alarm already exist. A lost reply or restart replays this
    // idempotent RPC before another workout page is imported.
    this.kv.put(healthPlannerTracking, { account: grant.sub, since });
  }
  recoveryDays(from: string, to: string, chat = false) {
    recoveryRange.parse({ from, to });
    const g = this.grant();
    if (
      !g?.health?.recovery ||
      (chat && !g.health.chatRecovery) ||
      g.reconnectRequired ||
      this.kv.get("closing")
    )
      return [];
    return this.recovery().days(from, to);
  }
  backfillWorkouts(from: string, to: string) {
    return this.run(async () => {
      recoveryRange.parse({ from, to });
      const g = this.grant();
      if (
        g?.kind !== "google-health" ||
        g.trackSince === undefined ||
        g.reconnectRequired ||
        this.kv.get("closing")
      )
        return null;
      return this.plannerFor(g).backfillWorkouts(g.sub, from, to);
    });
  }
  setHealthOptions(options: HealthOptions) {
    return this.run(async () => {
      const g = this.grant();
      if (g?.kind !== "google-health" || this.kv.get("closing") || g.reconnectRequired)
        return false;
      const health = grantedHealth(options, g.permissions);
      if (options.recovery !== health.recovery || options.trackWorkouts !== health.trackWorkouts)
        return false;
      g.trackSince = health.trackWorkouts ? (g.trackSince ?? Date.now()) : undefined;
      g.health = health;
      await this.ctx.storage.transaction(async (tx) => {
        this.kv.delete(healthPlannerTracking);
        this.kv.put("grant", g);
        this.recovery().restrict(health.recovery ? g.permissions : []);
        await tx.setAlarm(Date.now());
      });
      await this.syncWorkoutTracking(g);
      return true;
    });
  }
  options(options: Directions) {
    return this.run(() => this.setDirections(options));
  }
  private async setDirections(options: Directions) {
    const g = this.grant();
    if (
      !g ||
      g.reconnectRequired ||
      this.kv.get("closing") ||
      !scopes("google-calendar", options).every((s) => g.permissions.includes(s))
    )
      return false;
    if (g.options.exportEvents && !options.exportEvents) await this.cancelDeletions(g);
    await this.ctx.storage.transaction(async (tx) => {
      this.kv.put("grant", { ...g, options });
      this.kv.delete("scan");
      await tx.setAlarm(Date.now());
    });
    await this.reportExportPermission(g, options.exportEvents);
    return true;
  }
  disconnect() {
    this.analysisVersion++;
    return this.run(() => this.closeConnection());
  }
  private async closeConnection() {
    await this.scheduleDisconnectRetry();
    await this.finishDisconnect();
  }
  private async scheduleDisconnectRetry() {
    await this.ctx.storage.transaction(async (tx) => {
      const attempts = this.kv.get<number>("close-attempts") ?? 0;
      this.kv.put("close-attempts", attempts + 1);
      this.kv.put("closing", true);
      this.kv.delete("pending");
      await tx.setAlarm(Date.now() + Math.min(60, 2 ** Math.min(attempts, 6)) * minute);
    });
  }
  private async finishDisconnect() {
    const g = this.grant();
    if (g?.agentSearch) {
      await this.plannerFor(g).setGmailAgentGrant(null);
    }
    if (g?.kind === "google-calendar") {
      await this.reportExportPermission(g, false);
      await this.cancelDeletions(g);
      try {
        const api = googleCalendar(await this.auth(g));
        if (api.notifications && !g.reconnectRequired)
          await this.watches.refresh(api.notifications, "", []);
      } catch {
        /* An unusable or revoked credential must still be removable. */
      }
    }
    if (g?.kind === "gmail" && !g.agentSearch) {
      await this.plannerFor(g).setMailConsent(null);
      const directory = this.env.GMAIL_DIRECTORY.getByName(g.email);
      if ((await directory.owner()) === this.id) {
        try {
          if (!g.reconnectRequired)
            await gmailInbox(await this.auth(g), this.env.GMAIL_PUBSUB_TOPIC!).stop();
        } catch {
          /* Unrouted watches expire. */
        }
        await directory.release(this.id);
      }
      await this.releaseOldMailboxes();
    }
    if (g?.kind === "google-health")
      await this.env.USER_PLANNER.get(
        this.env.USER_PLANNER.idFromString(g.planner),
      ).clearWearableWorkouts(g.sub);
    this.cachedAuth = undefined;
    this.mailJobs = undefined;
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.deleteAlarm();
  }
  async calendarNotice(channel: string, secret: string, resource: string) {
    if (
      !this.watches.matches(channel, secret, resource) ||
      this.grant()?.kind !== "google-calendar"
    )
      return false;
    await this.wake();
    return true;
  }
  async wake(email?: string) {
    const g = this.grant();
    if (
      this.kv.get("closing") ||
      !g ||
      g.reconnectRequired ||
      (email && (g.kind !== "gmail" || g.email !== email))
    )
      return;
    await this.ctx.storage.transaction(async (tx) => {
      this.kv.put("wake", crypto.randomUUID());
      await tx.setAlarm(Math.max(Date.now(), g.retryAt ?? 0));
    });
  }
  async historyRequest(
    request: string,
    turn: string,
    calendar: string,
    page: number,
    expectedGeneration: string,
  ) {
    const g = this.grant();
    if (
      g?.kind !== "gmail" ||
      !g.agentSearch ||
      g.generation !== expectedGeneration ||
      !g.agentClient || gmailAgentConfigurationIssue(this.env) ||
      !this.env.AI ||
      !request.trim() ||
      this.kv.get("closing") ||
      g.reconnectRequired
    )
      throw new Error("Connect Gmail with the agent client in Settings to search mail.");
    const active = () =>
      !this.kv.get("closing") &&
      this.grant()?.generation === g.generation &&
      !this.grant()?.reconnectRequired &&
      this.kv.get("history-turn") === turn;
    type SearchSession = {
      turn: string;
      generation?: string;
      scope: MailSearchScope;
      pages: MailCursor[];
      expires: number;
    };
    const stored = this.kv.get<SearchSession>("history-search");
    const session =
      stored?.turn === turn && stored.generation === g.generation && stored.expires > Date.now()
        ? stored
        : undefined;
    if (!Number.isInteger(page) || page < 0 || page > 20 || page > (session?.pages.length ?? 0))
      throw new Error("Invalid Gmail result page.");
    this.kv.put("history-turn", turn);
    const scope =
      session?.scope ?? (await requestedMail(this.env.AI, request.slice(0, 12000), calendar));
    if (!scope || !active())
      throw new Error("Gmail history requires an explicit search request in this Main turn.");
    const result = await searchGoogleMail(await this.auth(g), scope, active,
      page ? session?.pages[page - 1] : undefined).catch(async (error: unknown) => {
      if (!invalidGoogleGrant(error)) throw error;
      await this.run(async () => {
        if (!active()) return;
        this.cachedAuth = undefined;
        const revoked = { ...g, reconnectRequired: true, error: "Google access expired or was revoked. Reconnect Gmail search." };
        await this.ctx.storage.transaction(async (tx) => {
          this.kv.put("grant", revoked);
          await tx.setAlarm(Date.now());
        });
        await this.syncGmailAgentGrant(revoked);
      });
      throw new Error("Reconnect Gmail search in Settings → Agents.");
    });
    if (!active()) throw new Error("Gmail access ended.");
    const pages = session?.pages ?? [];
    if (result.cursor) pages[page] = result.cursor;
    this.kv.put("history-search", {
      turn,
      generation: g.generation,
      scope,
      pages,
      expires: Date.now() + 600000,
    } satisfies SearchSession);
    return {
      messages: result.messages.map((m) => ({
        ...m,
        viewUrl: m.viewUrl ?? gmailSource(g.email, { id: m.id, threadId: m.threadId }),
      })),
      more: result.more,
      nextPage: result.more && page < 20 ? page + 1 : null,
    };
  }
  closeHistoryTurn(turn: string) {
    if (this.kv.get("history-turn") === turn) {
      this.kv.delete("history-turn");
      this.kv.delete("history-search");
    }
  }
  private plannerFor(g: Grant) {
    return this.env.USER_PLANNER.get(this.env.USER_PLANNER.idFromString(g.planner));
  }
  private async syncGmailAgentGrant(g: Grant) {
    await this.plannerFor(g).setGmailAgentGrant(g.reconnectRequired ? null : g.generation ?? null);
    await this.ctx.storage.deleteAlarm();
  }
  private analysisVersion = 0;
  setMailSuggestions(enabled: boolean) {
    if (!enabled) this.analysisVersion++;
    return this.run(async () => {
      const g = this.grant();
      if (g?.kind !== "gmail" || this.kv.get("closing")) return false;
      g.mailSuggestionsSince = enabled ? (g.mailSuggestionsSince ?? Date.now()) : undefined;
      await this.plannerFor(g).setMailConsent(g.mailSuggestionsSince ?? null);
      this.ctx.storage.transactionSync(() => {
        if (!enabled) {
          this.suggestions().clear();
        }
        this.kv.put("grant", g);
      });
      return true;
    });
  }
  // The ID-only receiver remains available independently of content analysis.
  protected receiveEmail: EmailReceiver = async () => {};
  private mailJobs?: MailSuggestions;
  private suggestions() {
    return (this.mailJobs ??= new MailSuggestions(this.ctx.storage.sql));
  }
  private async releaseOldMailboxes(current?: string) {
    for (const [key, email] of this.kv.list<string>({ prefix: "release-mailbox:" })) {
      if (email !== current) await this.env.GMAIL_DIRECTORY.getByName(email).release(this.id);
      this.kv.delete(key);
    }
  }
  private async mail(g: Grant, email: Email) {
    const version=this.analysisVersion;
    if(this.kv.get("mail-planner-generation")!==g.generation && g.generation) {
      await this.plannerFor(g).setMailConsent(g.mailSuggestionsSince ?? null);
      this.kv.put("mail-planner-generation",g.generation);
    }
    const now = Date.now();
    const wake = this.kv.get<string>("wake");
    let pollAt = this.kv.get<number>("mail-next-read") ?? 0;
    if (pollAt <= now || wake !== this.kv.get<string>("mail-last-wake")) {
      const directory = this.env.GMAIL_DIRECTORY.getByName(g.email);
      await this.releaseOldMailboxes(g.email);
      if (!(await directory.claim(this.id))) throw new Error("Mailbox already connected");
      let progress = this.kv.get<MailProgress>("mail");
      if (!progress) {
        progress = { ...(await email.start()), since: g.installed, recovering: true };
        this.kv.put("mail", progress);
      }
      if(g.mailSuggestionsSince!==undefined) progress.since=Math.max(progress.since,g.mailSuggestionsSince);
      const next = await readMailPage(
        email,
        g.email,
        progress,
        async (mailbox, message) => {
          const key = "received:" + message.id;
          if (this.kv.get(key)) return;
          await this.receiveEmail(mailbox, message);
          this.ctx.storage.transactionSync(() => {
            if (g.mailSuggestionsSince !== undefined) this.suggestions().enqueue(message, now);
            this.kv.put(key, true);
          });
        },
        now,
      );
      const morePages = !!next.page || !!next.recovering;
      pollAt = morePages ? now : now + 5 * minute;
      if (!morePages) g.lastSync = Date.now();
      this.ctx.storage.transactionSync(() => {
        this.kv.put("mail", next);
        this.kv.put("mail-next-read", pollAt);
        if (wake) this.kv.put("mail-last-wake", wake);
      });
    }
    const since = g.mailSuggestionsSince;
    if (since !== undefined) {
      const jobs = this.suggestions();
      await jobs.processOne(Date.now(), async (message) => {
        if (!email.excerpt || !this.env.AI) throw new Error("Mail suggestions unavailable");
        const planner = this.plannerFor(g);
        // Also upgrades grants installed before the planner held an analysis epoch.
        await planner.setMailConsent(since);
        const id = await stableInboxKey([g.sub, message.id]);
        const thread = await stableInboxKey([g.sub, message.threadId ?? message.id]);
        let result = jobs.result(message.id);
        if (result?.id !== id || result.since !== since) {
          const excerpt = await email.excerpt(message.id, since);
          if (!excerpt || excerpt.receivedAt < since) return;
          if (this.analysisVersion !== version) return;
          const context = await planner.mailContext(thread);
          let decision = await triageMail(this.env.AI, excerpt, context);
          if (this.analysisVersion !== version) return;
          if (decision.needsBody && email.currentText) {
            const text = await email.currentText(message.id);
            decision = await triageMail(this.env.AI, { ...excerpt, text }, context);
          }
          if (decision.needsBody || decision.mode === "quiet") return;
          result = { id, since, decision, receivedAt: excerpt.receivedAt };
          jobs.saveResult(message.id,result);
        }
        if (this.analysisVersion !== version) return;
        await planner.receiveMail({ ...result, thread, source: gmailSource(g.email, message) });
      });
      pollAt = Math.min(pollAt, jobs.nextDue() ?? Infinity);
    }
    return Math.max(1, pollAt - Date.now());
  }
  private async calendars(g: Grant, calendar: Calendar) {
    if (!this.kv.get("scan") && calendar.notifications) {
      const ids = [
        g.options.importEvents ? "primary" : null,
        g.options.importEvents || g.options.exportEvents ? g.destination : null,
      ].filter((id): id is string => !!id);
      await this.watches.refresh(
        calendar.notifications,
        new URL("/hooks/google-calendar", connectorOrigin(this.env)).href,
        ids,
      );
    }
    if (!g.options.importEvents && !g.options.exportEvents) return null;
    const planner = this.env.USER_PLANNER.get(this.env.USER_PLANNER.idFromString(g.planner));
    const now = Date.now();
    const scan = this.kv.get<Scan>("scan") ?? {
      id: crypto.randomUUID(),
      start: new Date(now - 30 * day).toISOString(),
      end: new Date(now + 90 * day).toISOString(),
      stage: g.options.importEvents ? "import" : "export",
      after: "",
    };
    if (scan.stage === "import") {
      const page = await calendar.occurrences(scan.start, scan.end, scan.page);
      await planner.importCalendar(g.sub, scan.id, page.events);
      scan.page = page.nextPage;
      if (!scan.page) scan.stage = "sweep";
    } else if (scan.stage === "sweep") {
      if (!(await planner.finishCalendarImport(g.sub, scan.id))) scan.stage = "export";
    } else {
      const rows = await planner.calendarExports(g.sub, scan.after);
      if (!rows.length) {
        this.kv.delete("scan");
        return 5 * minute;
      }
      if (!g.destination && g.options.exportEvents) {
        g.destination = await calendar.destination(this.id);
        this.kv.put("grant", g);
      }
      if (g.destination) {
        for (const row of rows) {
          let result;
          try {
            result = await reconcileExport(
              calendar,
              g.destination,
              this.id,
              g.options,
              row,
              (id, remoteId, revision) => planner.beginCalendarDeletion(id, remoteId, revision),
            );
          } catch (e) {
            if (e instanceof CalendarDestinationMissing) {
              // The missing copy no longer proves its last version, so preserve the local event.
              await planner.cancelCalendarDeletions(g.sub);
              delete g.destination;
              this.kv.delete("scan");
              return 1;
            }
            // Skip an invalid or concurrently modified event; unrelated links still progress.
            // Transient service and quota errors back off the connection.
            if (![400, 404, 409, 410, 412].includes(httpStatus(e) ?? 0)) throw e;
            result = { kind: "conflict" } as const;
          }
          if (result)
            await planner.finishCalendarExport(
              row.link.taskId,
              row.link.remoteId,
              row.task,
              result,
            );
          scan.after = row.link.taskId;
          this.kv.put("scan", scan);
        }
      }
      scan.after = rows[rows.length - 1].link.taskId;
    }
    this.kv.put("scan", scan);
    return 1;
  }
  async alarm() {
    await this.run(async () => {
      if (this.kv.get("closing")) {
        await this.scheduleDisconnectRetry();
        try {
          await this.finishDisconnect();
        } catch {
          // The persisted alarm owns cleanup backoff, including across object restarts.
          console.warn("Google connector disconnect cleanup will retry");
        }
        return;
      }
      const g = this.grant();
      if (g?.agentSearch) {
        // Retry publishing the capability without starting a mailbox watch.
        await this.ctx.storage.setAlarm(Date.now() + minute);
        await this.syncGmailAgentGrant(g);
        return;
      }
      if (!g || g.reconnectRequired) return;
      const wake = this.kv.get<string>("wake");
      // Recover after interruption even if the platform exhausts its short retry window.
      await this.ctx.storage.setAlarm(Date.now() + 5 * minute);
      let delay: number | null;
      try {
        const auth = await this.auth(g);
        let paused = false;
        let recoveryError=false;
        switch (g.kind) {
          case "gmail":
            delay = await this.mail(g, gmailInbox(auth, this.env.GMAIL_PUBSUB_TOPIC!));
            break;
          case "google-calendar":
            delay = await this.calendars(g, googleCalendar(auth));
            break;
          case "google-health": {
            await this.syncWorkoutTracking(g);
            const planner = this.plannerFor(g);
            const summary = g.health?.recovery
              ? await this.recovery().sync(auth, g.permissions, Date.now())
              : undefined;
            recoveryError = summary?.error ?? false;
            const epoch = scopes(g.kind, g.options).every((s) => g.permissions.includes(s))
              ? await planner.fitnessImportEpoch()
              : null;
            const result = epoch
              ? await importWorkoutPage(
                  this.kv,
                  googleHealth(auth),
                  g.installed,
                  epoch,
                  (scan, rows, complete, window) =>
                    planner.applyWorkoutPage(
                      g.sub,
                      epoch,
                      scan,
                      rows,
                      complete,
                      window,
                      g.trackSince,
                    ),
                )
              : "paused";
            paused = result === "paused" && !summary;
            delay = Math.min(summary?.delay ?? Infinity, result === "continue" ? 1 : 15 * minute);
            break;
          }
        }
        await this.reportExportPermission(g, g.options.exportEvents);
        g.error = recoveryError
          ? "Some recovery readings could not sync. Retrying."
          : paused
            ? "Enable Fitness in Settings → Plugins to import workouts."
            : undefined;
        g.failures = 0;
        g.retryAt = undefined;
        if (g.kind !== "gmail" && !paused && delay !== 1) g.lastSync = Date.now();
      } catch (err) {
        if (invalidGoogleGrant(err)) {
          this.cachedAuth = undefined;
          if (g.kind === "gmail") {
            await this.plannerFor(g).setMailConsent(null);
            await this.env.GMAIL_DIRECTORY.getByName(g.email).release(this.id);
            await this.releaseOldMailboxes();
          }
          await this.reportExportPermission(g, false);
          await this.ctx.storage.transaction(async (tx) => {
            this.kv.put("grant", {
              ...g,
              reconnectRequired: true,
              retryAt: undefined,
              error: "Google access was revoked or expired. Reconnect with Google to resume sync.",
            });
            await tx.deleteAlarm();
          });
          return;
        }
        g.failures = (g.failures ?? 0) + 1;
        const status = httpStatus(err);
        g.error =
          err instanceof Error && err.message === "Mailbox already connected"
            ? err.message
            : status === 401 || status === 403
              ? "Google access needs attention. Reconnect or check provider permissions."
              : "Sync interrupted. Retrying automatically.";
        if (g.kind === "google-calendar" && g.error.startsWith("Google access needs attention"))
          await this.reportExportPermission(g, false);
        if (g.kind === "google-calendar" && (status === 410 || status === 400))
          this.kv.delete("scan");
        if (g.kind === "google-health" && status === 400) resetWorkoutScan(this.kv);
        const retryAfter = (err as { response?: { headers?: Headers } })?.response?.headers?.get?.(
          "Retry-After",
        );
        const wait = retryAfter
          ? /^\d+$/.test(retryAfter)
            ? Number(retryAfter) * 1000
            : Date.parse(retryAfter) - Date.now()
          : 0;
        delay = Math.max(
          Number.isFinite(wait) ? wait : 0,
          Math.min(60 * minute, 5000 * 2 ** Math.min(g.failures, 10)),
        );
        g.retryAt = Date.now() + delay;
      }
      await this.ctx.storage.transaction(async (tx) => {
        this.kv.put("grant", g);
        if (this.kv.get("wake") !== wake && !g.retryAt) delay = 1;
        if (delay === null) await tx.deleteAlarm();
        else await tx.setAlarm(Date.now() + delay);
      });
    });
  }
  calendarExportState() {
    const grant = this.grant();
    return grant?.kind === "google-calendar"
      ? {
          account: grant.sub,
          enabled:
            !grant.reconnectRequired &&
            grant.options.exportEvents &&
            !this.kv.get("closing") &&
            scopes("google-calendar", { importEvents: false, exportEvents: true }).every((scope) =>
              grant.permissions.includes(scope),
            ),
        }
      : null;
  }
  reviewContext(kind: ConnectorKind) {
    const g = this.grant();
    if (!g || this.kv.get("closing")) return null;
    return {
      account: g.email,
      generation: g.generation ?? String(g.installed),
      directions: g.options,
      kind,
    };
  }
  executeReviewed(command: ReviewedConnectorCommand, receiptId: string) {
    return this.run(async () => {
      const { kind, generation, account, action } = command;
      const key = "agent-receipt:" + receiptId;
      const saved = this.kv.get<"applied" | "awaiting-provider">(key);
      if (saved) return saved;
      const current = this.reviewContext(kind);
      if (!current && action.op === "disconnectProvider") return "applied" as const;
      if (!current || current.generation !== generation || current.account !== account)
        throw new Error("The Google connection changed. Review the current account.");
      if (action.op === "disconnectProvider") {
        await this.closeConnection();
        return "applied" as const;
      }
      if (kind !== "google-calendar") throw new Error("Calendar connection required.");
      // An earlier attempt may have committed the planner admission before the
      // connection object persisted its receipt. Recover without a second write.
      const awaitsProvider =
        action.op === "deletePublishedEvent" || (action.op === "setCalendarLink" && action.enabled);
      if (awaitsProvider) {
        const g = this.grant()!;
        const planner = this.env.USER_PLANNER.get(this.env.USER_PLANNER.idFromString(g.planner));
        const receipt = await planner.calendarActionReceipt(receiptId);
        if (receipt) {
          if (receipt === "awaiting-provider") await this.wake();
          // The planner owns the final inbox outcome, including a callback that already arrived.
          this.kv.put(key, "awaiting-provider");
          return "awaiting-provider" as const;
        }
      }
      if (action.op === "calendarSyncDirections") {
        const same = (a: Directions, b: Directions) =>
          a.importEvents === b.importEvents && a.exportEvents === b.exportEvents;
        if (!same(current.directions, action.after)) {
          if (!same(current.directions, action.before) || !(await this.setDirections(action.after)))
            throw new Error("Sync settings or grant changed. Review current settings.");
        }
      } else if (action.op === "setCalendarLink") {
        if (
          !(await this.setLink(
            action.taskId,
            action.enabled,
            { revision: action.revision, status: action.before },
            receiptId,
          ))
        )
          throw new Error("Calendar link changed. Review the event and export access.");
      } else if (!(await this.queueDeletion(action.taskId, action.revision, receiptId))) {
        throw new Error("Event or export permission changed. Review its current version.");
      }
      const result = awaitsProvider ? ("awaiting-provider" as const) : ("applied" as const);
      this.kv.put(key, result);
      return result;
    });
  }
  deleteEvent(taskId: string, revision: number) {
    return this.run(() => this.queueDeletion(taskId, revision));
  }
  private async queueDeletion(taskId: string, revision: number, receiptId?: string) {
    const g = this.grant();
    if (!g?.options.exportEvents || g.reconnectRequired || this.kv.get("closing")) return false;
    const planner = this.env.USER_PLANNER.get(this.env.USER_PLANNER.idFromString(g.planner));
    if (!(await planner.requestCalendarDeletion(taskId, g.sub, revision, receiptId))) return false;
    await this.wake();
    return true;
  }
  link(taskId: string, enabled: boolean) {
    return this.run(() => this.setLink(taskId, enabled));
  }
  private async setLink(
    taskId: string,
    enabled: boolean,
    expected?: { revision: number; status: string },
    receiptId?: string,
  ) {
    const g = this.grant();
    if (
      !g ||
      (enabled && g.reconnectRequired) ||
      this.kv.get("closing") ||
      (enabled && !g.options.exportEvents)
    )
      return false;
    const planner = this.env.USER_PLANNER.get(this.env.USER_PLANNER.idFromString(g.planner));
    if (!(await planner.publishCalendar(taskId, g.sub, enabled, expected, receiptId))) return false;
    await this.wake();
    return true;
  }
}
