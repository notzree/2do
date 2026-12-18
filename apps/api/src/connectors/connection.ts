import { RecoveryStore, sleepScope, vitalsScope } from "./recovery.ts";
import {
  configToLegacyFilter,
  defaultEmailFilterConfig,
  defaultGmailTriageFilter,
  defaultMailCapabilities,
  emailFilterConfig,
  legacyFilterToConfig,
  mailCapabilities as mailCapabilitiesSchema,
  type EmailFilterConfig,
  type GmailLabel,
  type GmailTriageFilter,
  type MailCapabilities,
  defaultHealthOptions,
  recoveryRange,
  type HealthOptions,
} from "../interfaces/connectors.ts";
import { googleHealth } from "./google-health.ts";
import { importWorkoutPage, resetWorkoutScan } from "./workout-intake.ts";
import { MailSuggestions } from "./mail-suggestions.ts";
import {
  EmailOutboundOutbox,
  gmailComposeTransport,
  type EmailThreadContext,
} from "./email-outbound.ts";
import { gmailSource } from "./mail-candidate.ts";
import { requestedMail, searchGoogleMail, GmailReadDenied, GmailToolError, gmailProvider, type MailCursor, type MailSearchScope } from "./gmail-history.ts";
import { UnsupportedElicitation, type ElicitationRound } from "../mcp/elicitation-client.ts";
import type { InboxItem } from "../interfaces/agent-inbox.ts";
import type { MailMessage } from "../interfaces/gmail-search.ts";
import type { ElicitationReply, McpContinuation } from "../interfaces/elicitation.ts";
import { stableInboxKey } from "../core/agent-keys.ts";
import type { ReviewedConnectorCommand } from "./inbox-actions.ts";
import { CalendarWatches } from "./calendar-watches.ts";
import { constantTimeEqual } from "../core/constant-time.ts";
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
  gmailComposeScope,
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
    ...(requested.overviewActivity!==undefined && {overviewActivity:requested.overviewActivity && activity && permissions.includes(vitalsScope)}),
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
  mailCapabilities?: MailCapabilities;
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
  mailFilter?: GmailTriageFilter;
  mailFilterConfig?: EmailFilterConfig;
  mailCapabilities?: MailCapabilities;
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

type GmailSearchSession = {
  turn: string;
  generation?: string;
  scope: MailSearchScope;
  pages: (MailCursor | null)[];
  expires: number;
};

export class GoogleConnection extends DurableObject<ConnectorEnv> {
  private retentionReady = false;
  private ensureRetentionTable() {
    if (this.retentionReady) return;
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS connector_kv_ttl (key TEXT PRIMARY KEY, expires INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS connector_kv_ttl_expires ON connector_kv_ttl(expires)",
    );
    this.retentionReady = true;
  }
  private trackRetention(key: string, ttlMs: number, now = Date.now()) {
    this.ensureRetentionTable();
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO connector_kv_ttl(key,expires) VALUES(?,?)",
      key,
      now + ttlMs,
    );
  }
  pruneRetention(now = Date.now(), limit = 100) {
    this.ensureRetentionTable();
    const expired = this.ctx.storage.sql
      .exec<{ key: string }>(
        "SELECT key FROM connector_kv_ttl WHERE expires <= ? ORDER BY expires LIMIT ?",
        now,
        limit,
      )
      .toArray();
    if (!expired.length) return 0;
    this.ctx.storage.transactionSync(() => {
      for (const { key } of expired) {
        this.kv.delete(key);
        this.ctx.storage.sql.exec("DELETE FROM connector_kv_ttl WHERE key=?", key);
      }
    });
    return expired.length;
  }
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
  private readonly watches = new CalendarWatches(
    this.ctx.storage.kv,
    this.ctx.id.toString(),
    this.env.GOOGLE_TOKEN_KEY,
  );
  private tail: Promise<unknown> = Promise.resolve();
  // Serialize provider state changes for this connection only. Webhook admission is independent.
  private run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.tail.then(job, job);
    this.tail = next.catch(() => {});
    return next;
  }
  status(kind: ConnectorKind) {
    const grant = this.grant();
    // A previously blocked grant may be in hour-long backoff when the migration ships.
    if (kind === "gmail" && grant?.error === "Mailbox already connected" &&
        !grant.reconnectRequired && !this.kv.get("closing") && !this.kv.get("mail-routing-upgrade")) {
      this.ctx.waitUntil(this.ctx.storage.transaction(async tx => {
        if (this.kv.get("mail-routing-upgrade")) return;
        this.kv.put("mail-routing-upgrade", true);
        await tx.setAlarm(Date.now());
      }));
    }
    const issue = configurationIssue(this.env, kind);
    return {
      configured: issue === null,
      reconnectRequired: grant?.reconnectRequired ?? false,
      account: grant?.email ?? null,
      directions: grant?.options ?? disabled,
      ...(kind === "gmail" && {
        mailFilter: grant?.mailFilter ?? (grant?.mailFilterConfig ? configToLegacyFilter(grant.mailFilterConfig) : defaultGmailTriageFilter),
        mailFilterConfig: this.effectiveMailFilter(grant),
        mailSuggestions: grant?.mailSuggestionsSince !== undefined,
        mailComposeAuthorized: Boolean(grant?.permissions?.includes(gmailComposeScope)),
        mailCapabilities: this.effectiveMailCapabilities(grant),
        ...(grant?.mailSuggestionsSince !== undefined && { mailAnalysisRetry: this.suggestions().retryStatus() }),
      }),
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
  begin(
    planner: string,
    kind: ConnectorKind,
    options: Directions,
    healthOptions?: HealthOptions,
    agentSearch = false,
    requestedMailCaps?: MailCapabilities,
  ) {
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
      const mailCaps =
        kind === "gmail" && !agentSearch
          ? (requestedMailCaps ?? this.grant()?.mailCapabilities ?? defaultMailCapabilities)
          : undefined;
      const requested = scopes(kind, options);
      if (health?.recovery) requested.push(sleepScope, vitalsScope);
      else if(health?.overviewActivity)requested.push(vitalsScope);
      if (mailCaps && (mailCaps.draft || mailCaps.send)) requested.push(gmailComposeScope);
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
        ...(mailCaps && { mailCapabilities: mailCaps }),
        agentClient,
        ...(agentSearch && { agentSearch: true as const }),
      } satisfies Pending);
      return { url } as const;
    });
  }
  cancelPending(state?: string) {
    return this.run(async () => {
      const p = this.kv.get<Pending>("pending");
      if (p && (!state || constantTimeEqual(p.state, state))) this.kv.delete("pending");
    });
  }
  complete(state: string, code: string, agentSearch = false) {
    return this.run(async () => {
      const p = this.kv.get<Pending>("pending");
      if (!p || !constantTimeEqual(p.state, state) || p.expires < Date.now() || !!p.agentSearch !== agentSearch)
        return "Invalid or expired consent. Start again in Settings.";
      this.kv.delete("pending");
      const client = oauth(this.env, p.kind, p.agentClient, agentSearch);
      let tokens: {
        refresh_token?: string | null;
        id_token?: string | null;
        scope?: string;
      };
      let identity: Awaited<ReturnType<typeof verifiedGoogleIdentity>>;
      try {
        ({ tokens } = await client.getToken({ code, codeVerifier: p.codeVerifier }));
        identity = await verifiedGoogleIdentity(
          tokens.id_token ?? "",
          p.agentClient ?? this.env.GOOGLE_CLIENT_ID!,
        );
      } catch (error) {
        console.warn(
          JSON.stringify({
            event: "google_oauth_complete_failed",
            kind: p.kind,
            agentSearch,
            name: error instanceof Error ? error.name : "unknown",
          }),
        );
        return "Could not verify Google authorization. Start again in Settings.";
      }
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
        ...(p.kind === "gmail" && !agentSearch && !previous && {
          mailFilterConfig: defaultEmailFilterConfig,
          mailFilter: configToLegacyFilter(defaultEmailFilterConfig),
        }),
        ...(p.kind === "gmail" && !agentSearch && {
          mailCapabilities: permissions.includes(gmailComposeScope)
            ? (p.mailCapabilities ?? previous?.mailCapabilities ?? defaultMailCapabilities)
            : defaultMailCapabilities,
        }),
        options: p.kind === "google-calendar" ? p.options : disabled,
        error: undefined,
        failures: 0,
        reconnectRequired: false,
        retryAt: undefined,
      };
      this.cachedAuth = undefined;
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
          this.recovery().restrict(permissions,health.recovery,!!health.overviewActivity);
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
  private cachedAuth?: { key: string; client: ReturnType<typeof oauth> };
  private async auth(g: Grant) {
    const key = `${g.generation ?? ""}:${g.token}`;
    if (this.cachedAuth?.key === key) return this.cachedAuth.client;
    const client = oauth(this.env, g.kind, g.agentClient, g.agentSearch);
    client.setCredentials({
      refresh_token: await unseal(g.token, this.env.GOOGLE_TOKEN_KEY!, this.id),
    });
    this.cachedAuth = { key, client };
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
      !(g?.health?.recovery || g?.health?.overviewActivity) ||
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
      if (options.recovery !== health.recovery || options.trackWorkouts !== health.trackWorkouts || !!options.overviewActivity !== !!health.overviewActivity)
        return false;
      g.trackSince = health.trackWorkouts ? (g.trackSince ?? Date.now()) : undefined;
      g.health = health;
      await this.ctx.storage.transaction(async (tx) => {
        this.kv.delete(healthPlannerTracking);
        this.kv.put("grant", g);
        this.recovery().restrict(g.permissions,health.recovery,!!health.overviewActivity);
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
    this.emailOutbox = undefined;
    await this.ctx.storage.deleteAll();
    // deleteAll drops SQLite tables while this object can still receive
    // alarms or a subsequent reconnect in the same isolate.
    this.retentionReady = false;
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
  ): Promise<InboxItem |
    { messages: MailMessage[]; more: boolean; nextPage: number | null }> {
    const g = this.grant();
    if (
      g?.kind !== "gmail" ||
      !g.agentSearch ||
      g.generation !== expectedGeneration ||
      !g.agentClient || gmailAgentConfigurationIssue(this.env) ||
      (!request.trim() && page === 0) ||
      this.kv.get("closing") ||
      g.reconnectRequired
    )
      throw new Error("Connect Gmail with the agent client in Settings to search mail.");
    const active = () =>
      !this.kv.get("closing") &&
      this.grant()?.generation === g.generation &&
      !this.grant()?.reconnectRequired &&
      this.kv.get("history-turn") === turn;
    const fromApproval = !request.trim();
    const stored = fromApproval ? this.approvedSearches()[turn] : this.kv.get<GmailSearchSession>("history-search");
    const session =
      stored?.turn === turn && stored.generation === g.generation && stored.expires > Date.now()
        ? stored
        : undefined;
    if (!Number.isInteger(page) || page < 0 || page > 20 || page > (session?.pages.length ?? 0))
      throw new Error("Invalid Gmail result page.");
    if (fromApproval && !session?.pages[page - 1]) throw new Error("This Gmail result page expired.");
    this.kv.put("history-turn", turn);
    const scope =
      session?.scope ?? (this.env.AI && await requestedMail(this.env.AI, request.slice(0, 12000), calendar));
    if (!scope || !active())
      throw new Error("Gmail history requires an explicit search request in this Main turn.");
    const workflow = await stableInboxKey(["gmail-read", turn, page, expectedGeneration]);
    const result = await searchGoogleMail(await this.auth(g), scope, active,
      page ? session?.pages[page - 1] ?? undefined : undefined, { workflow, generation: expectedGeneration, turn, page }).catch(async (error: unknown) => {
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
    if (!active()) throw new Error("The Gmail search turn or connected account changed during the lookup.");
    if (result.question) {
      const receipt = await this.plannerFor(g).recordGmailApproval(JSON.stringify(result.question));
      return JSON.parse(receipt) as InboxItem;
    }
    const pages = session?.pages ?? [];
    if (result.cursor) pages[page] = result.cursor;
    const updated = {
      turn,
      generation: g.generation,
      scope,
      pages,
      expires: Date.now() + 600000,
    } satisfies GmailSearchSession;
    if (fromApproval) this.kv.put("approved-searches", { ...this.approvedSearches(), [turn]: updated });
    else this.kv.put("history-search", updated);
    return {
      messages: result.messages.map((m) => ({
        ...m,
        viewUrl: m.viewUrl ?? gmailSource(g.email, { id: m.id, threadId: m.threadId }),
      })),
      more: result.more,
      nextPage: result.more && page < 20 ? page + 1 : null,
    };
  }
  async resumeGmailRead(saved: McpContinuation, reply: ElicitationReply): Promise<ElicitationRound | { kind: "failed"; text: string }> {
    const state = saved.gmail;
    const grant = this.grant();
    const active = () => !!state && !this.kv.get("closing") && this.grant()?.generation === state.generation &&
      !this.grant()?.reconnectRequired;
    if (!state || saved.provider !== gmailProvider || !grant?.agentSearch || !active() ||
        gmailAgentConfigurationIssue(this.env) || grant.agentClient !== this.env.GMAIL_AGENT_CLIENT_ID)
      return { kind: "failed", text: "The Gmail connection changed. Start a new search." };
    try {
      const result = await searchGoogleMail(await this.auth(grant), state.scope, active, undefined, {
        generation: state.generation, workflow: saved.workflow, turn: state.turn, page: state.page,
        resume: { continuation: saved, reply },
      });
      if (!active()) throw new UnsupportedElicitation("Gmail access ended.");
      if (result.question) return result.question;
      const messages = result.messages.map(m => ({
        ...m, viewUrl: m.viewUrl ?? gmailSource(grant.email, { id: m.id, threadId: m.threadId }),
      }));
      const nextPage = result.cursor && state.page < 20 ? state.page + 1 : undefined;
      if (nextPage && result.cursor) {
        const pages: (MailCursor | null)[] = Array(nextPage).fill(null);
        pages[state.page] = result.cursor;
        this.kv.put("approved-searches", { ...this.approvedSearches(), [state.turn]: {
          turn: state.turn, generation: state.generation, scope: state.scope,
          expires: Date.now() + 600000, pages,
        } });
      }
      return {
        kind: "complete", text: `Gmail returned ${messages.length} matching messages.`,
        mailResult: { generation: state.generation, data: JSON.stringify({ messages, more: result.more, nextPage: nextPage ?? null }),
          ...(nextPage && { next: { turn: state.turn, page: nextPage } }) },
      };
    } catch (error) {
      if (error instanceof GmailReadDenied) return { kind: "complete", text: error.message };
      if (!active() || error instanceof UnsupportedElicitation || error instanceof GmailToolError)
        return { kind: "failed", text: error instanceof Error ? error.message : "Gmail access ended." };
      if (invalidGoogleGrant(error)) {
        await this.run(async () => {
          if (!active()) return;
          this.cachedAuth = undefined;
          const revoked = {
            ...grant,
            reconnectRequired: true,
            error: "Google access expired or was revoked. Reconnect Gmail search.",
          };
          await this.ctx.storage.transaction(async (tx) => {
            this.kv.put("grant", revoked);
            await tx.setAlarm(Date.now());
          });
          await this.syncGmailAgentGrant(revoked);
        });
        return { kind: "failed", text: "Gmail access expired. Reconnect Gmail search." };
      }
      throw error;
    }
  }
  private approvedSearches(): Record<string, GmailSearchSession> {
    const all = this.kv.get<Record<string, GmailSearchSession>>("approved-searches") ?? {};
    return Object.fromEntries(Object.entries(all).filter(([, session]) => session.expires > Date.now()));
  }
  closeHistoryTurn(turn: string, approved = false) {
    if (approved) {
      const sessions = this.approvedSearches();
      delete sessions[turn];
      this.kv.put("approved-searches", sessions);
    }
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
  private effectiveMailFilter(grant?: Grant): EmailFilterConfig {
    if (grant?.mailFilterConfig) return grant.mailFilterConfig;
    if (grant?.mailFilter) return legacyFilterToConfig(grant.mailFilter);
    return legacyFilterToConfig(defaultGmailTriageFilter);
  }
  setMailFilter(filter: GmailTriageFilter) {
    this.analysisVersion++;
    return this.run(async () => {
      const grant = this.grant();
      if (grant?.kind !== "gmail" || grant.agentSearch || this.kv.get("closing")) return false;
      this.kv.put("grant", { ...grant, mailFilter: filter, mailFilterConfig: legacyFilterToConfig(filter) });
      return true;
    });
  }

  setMailFilterConfig(input: EmailFilterConfig) {
    const config = emailFilterConfig.parse(input);
    this.analysisVersion++;
    return this.run(async () => {
      const grant = this.grant();
      if (grant?.kind !== "gmail" || grant.agentSearch || this.kv.get("closing")) return false;
      const previous = this.effectiveMailFilter(grant);
      const includeChanged =
        JSON.stringify([...previous.includeLabels].sort()) !==
        JSON.stringify([...config.includeLabels].sort());
      await this.ctx.storage.transaction(async (tx) => {
        this.kv.put("grant", {
          ...grant,
          mailFilter: configToLegacyFilter(config),
          mailFilterConfig: config,
        });
        if (includeChanged) {
          const mail = this.kv.get<MailProgress>("mail");
          if (mail) this.kv.put("mail", { ...mail, renewAt: 0 });
          this.kv.delete("mail-next-read");
          await tx.setAlarm(Date.now());
        }
      });
      return true;
    });
  }

  private mutedSenders(): string[] {
    return this.kv.get<string[]>("mail-muted-senders") ?? [];
  }

  /** Sync normalized muted senders from UserPlanner AgentMemory into Tier 0 gating. */
  syncMutedSenders(mutedSenders: string[]) {
    this.analysisVersion++;
    return this.run(async () => {
      const normalized = [...new Set(mutedSenders.map((s) => s.trim().toLowerCase()).filter(Boolean))].slice(0, 200);
      this.kv.put("mail-muted-senders", normalized);
      return true;
    });
  }

  listGmailLabels(refresh = false): Promise<GmailLabel[] | null> {
    return this.run(async () => {
      const grant = this.grant();
      if (grant?.kind !== "gmail" || grant.agentSearch || grant.reconnectRequired || this.kv.get("closing"))
        return null;
      const cached = this.kv.get<{ at: number; labels: GmailLabel[] }>("gmail-labels-cache");
      if (!refresh && cached && Date.now() - cached.at < 15 * minute) return cached.labels;
      const inbox = gmailInbox(
        await this.auth(grant),
        this.env.GMAIL_PUBSUB_TOPIC!,
        this.effectiveMailFilter(grant),
        grant.email,
      );
      const labels = (await inbox.labels?.()) ?? [];
      this.kv.put("gmail-labels-cache", { at: Date.now(), labels });
      return labels;
    });
  }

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
  private effectiveMailCapabilities(grant?: Grant): MailCapabilities {
    if (!grant || grant.kind !== "gmail" || grant.agentSearch) return defaultMailCapabilities;
    if (!grant.permissions?.includes(gmailComposeScope)) return defaultMailCapabilities;
    return { ...defaultMailCapabilities, ...grant.mailCapabilities };
  }

  setMailCapabilities(input: MailCapabilities): Promise<{ authorized: boolean; mailCapabilities: MailCapabilities }> {
    const requested = mailCapabilitiesSchema.parse(input);
    return this.run(async () => {
      const g = this.grant();
      if (g?.kind !== "gmail" || g.agentSearch || g.reconnectRequired || this.kv.get("closing")) {
        return { authorized: false, mailCapabilities: defaultMailCapabilities };
      }
      const needsScope = requested.draft || requested.send;
      const hasScope = Boolean(g.permissions?.includes(gmailComposeScope));
      if (needsScope && !hasScope) {
        return { authorized: false, mailCapabilities: this.effectiveMailCapabilities(g) };
      }
      const next: MailCapabilities = {
        draft: hasScope && requested.draft,
        send: hasScope && requested.send,
      };
      this.kv.put("grant", { ...g, mailCapabilities: next });
      return { authorized: true, mailCapabilities: next };
    });
  }

  async threadContext(threadId: string): Promise<EmailThreadContext | null> {
    const g = this.grant();
    if (!g || g.kind !== "gmail" || g.agentSearch || g.reconnectRequired || this.kv.get("closing")) {
      return null;
    }
    return gmailComposeTransport(await this.auth(g), g.email).threadContext(threadId);
  }

  private mailJobs?: MailSuggestions;
  private suggestions() {
    return (this.mailJobs ??= new MailSuggestions(this.ctx.storage.sql));
  }
  private emailOutbox?: EmailOutboundOutbox;
  private outbound() {
    return (this.emailOutbox ??= new EmailOutboundOutbox(this.ctx.storage.sql));
  }
  private async releaseOldMailboxes(current?: string) {
    for (const [key, email] of this.kv.list<string>({ prefix: "release-mailbox:" })) {
      if (email !== current) await this.env.GMAIL_DIRECTORY.getByName(email).release(this.id);
      this.kv.delete(key);
    }
  }
  // Called only by another connector holding a verified Google grant. Draining
  // this object's queue prevents a late legacy poll from racing the new owner.
  releaseRetiredGmailRoute(email: string, sub: string) {
    return this.run(async () => {
      const directory = this.env.GMAIL_DIRECTORY.getByName(email);
      if (await directory.owner() !== this.id) return;
      const g = this.grant();
      if (g?.kind === "gmail" && !g.agentSearch && g.email === email && !g.reconnectRequired) {
        if (g.sub !== sub || await this.plannerFor(g).connectorSignInProvider() !== "access") return;
        // Do not stop the provider watch or revoke the Google account's OAuth grant.
        // The replacement connection establishes its own cursor and consent epoch.
        await this.plannerFor(g).setMailConsent(null);
        this.analysisVersion++;
        this.cachedAuth = undefined;
        this.ctx.storage.transactionSync(() => {
          this.suggestions().clear();
          this.kv.put("grant", { ...g, token: "", mailSuggestionsSince: undefined, reconnectRequired: true,
            error: "Gmail intake moved to the planner using your current sign-in." } satisfies Grant);
          this.kv.delete("pending");
        });
      }
      await directory.release(this.id);
    });
  }

  private async claimMailRoute(g: Grant) {
    const directory = this.env.GMAIL_DIRECTORY.getByName(g.email);
    if (await directory.claim(this.id)) return;
    const previous = await directory.owner();
    if (previous && previous !== this.id && await this.plannerFor(g).connectorSignInProvider() === "workos") {
      const connections = this.env.GOOGLE_CONNECTION;
      await connections.get(connections.idFromString(previous)).releaseRetiredGmailRoute(g.email, g.sub);
    }
    if (!(await directory.claim(this.id))) throw new Error("Mailbox already connected");
  }

  // Internal RPC for the planner's run executor. A reference is usable only
  // for an actual recorded arrival under the same planner and consent epoch.
  async readArrival(planner: string, ref: {messageId:string; threadId?:string; since:number}, part: "excerpt" | "body" | "eligible") {
    const g = this.grant();
    if (!g || g.kind !== "gmail" || g.agentSearch || g.planner !== planner || g.reconnectRequired ||
        g.mailSuggestionsSince !== ref.since || this.kv.get("closing") || !this.kv.get("received:"+ref.messageId)) return null;
    const version = this.analysisVersion;
    const filter = this.effectiveMailFilter(g);
    const muted = this.mutedSenders();
    const inbox = gmailInbox(await this.auth(g), this.env.GMAIL_PUBSUB_TOPIC!, filter, g.email, muted);
    const refMessage = {id:ref.messageId, threadId:ref.threadId};
    let value: boolean | string | NonNullable<Awaited<ReturnType<NonNullable<Email["excerpt"]>>>> | null;
    try {
      value = part === "eligible" ? await inbox.eligible!(ref.messageId,ref.since)
        : part === "body" ? await inbox.currentText!(ref.messageId) : await inbox.excerpt!(ref.messageId,ref.since);
    } catch (error) {
      if (!invalidGoogleGrant(error)) throw error;
      await this.run(async () => {
        const latest = this.grant();
        if (!latest || latest.generation !== g.generation || latest.reconnectRequired) return;
        this.cachedAuth = undefined;
        await this.plannerFor(latest).setMailConsent(null);
        await this.env.GMAIL_DIRECTORY.getByName(latest.email).release(this.id);
        await this.releaseOldMailboxes();
        await this.ctx.storage.transaction(async (tx) => {
          this.suggestions().clear();
          this.kv.put("grant", {
            ...latest,
            reconnectRequired: true,
            retryAt: undefined,
            error: "Google access was revoked or expired. Reconnect with Google to resume sync.",
          });
          await tx.deleteAlarm();
        });
      });
      return null;
    }
    const current = this.grant();
    if (
      version !== this.analysisVersion ||
      current?.generation !== g.generation ||
      JSON.stringify(this.effectiveMailFilter(current)) !== JSON.stringify(filter) ||
      JSON.stringify(this.mutedSenders()) !== JSON.stringify(muted) ||
      current?.mailSuggestionsSince !== ref.since ||
      this.kv.get("closing") ||
      value === null ||
      value === false
    )
      return null;
    return {value, id:await stableInboxKey([g.sub,ref.messageId]), thread:await stableInboxKey([g.sub,ref.threadId ?? ref.messageId]),
      source:gmailSource(g.email,refMessage)};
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
      await this.releaseOldMailboxes(g.email);
      await this.claimMailRoute(g);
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
            this.trackRetention(key, 30 * day, now);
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
        const planner = this.plannerFor(g);
        await planner.setMailConsent(since);
        const saved = jobs.result(message.id);
        // Finish a previously classified delivery with its original receipt.
        if (saved && saved.since === since) {
          if (!email.eligible || await email.eligible(message.id, since))
            await planner.receiveMail({...saved,thread:await stableInboxKey([g.sub,message.threadId ?? message.id]),source:gmailSource(g.email,message)});
          return;
        }
        if (email.eligible && !(await email.eligible(message.id, since))) return;
        if (version !== this.analysisVersion) return;
        await planner.acceptRoutineEvent({
          kind:"email.received", source:"gmail", key:await stableInboxKey([g.sub,message.id]), epoch:since,
          reference:JSON.stringify({ messageId:message.id, threadId:message.threadId, since }),
        });

      });
      pollAt = Math.min(pollAt, jobs.nextDue() ?? Infinity);
    }
    const outbox = this.outbound();
    if (outbox.nextDue() !== null) {
      const transport = gmailComposeTransport(await this.auth(g), g.email);
      await outbox.processOne(Date.now(), {
        grant: g,
        closing: Boolean(this.kv.get("closing")),
        transport,
        settle: (itemId, outcome) => this.plannerFor(g).settleEmailAction(itemId, outcome),
      });
      const nextOut = outbox.nextDue();
      if (nextOut !== null) pollAt = Math.min(pollAt, nextOut);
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
      const pruneAt = this.kv.get<number>("connector:prune-at") ?? 0;
      if (Date.now() >= pruneAt) {
        this.pruneRetention(Date.now());
        this.kv.put("connector:prune-at", Date.now() + 60 * minute);
      }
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
            delay = await this.mail(
              g,
              gmailInbox(
                auth,
                this.env.GMAIL_PUBSUB_TOPIC!,
                this.effectiveMailFilter(g),
                g.email,
                this.mutedSenders(),
              ),
            );
            break;
          case "google-calendar":
            delay = await this.calendars(
              g,
              googleCalendar(auth, {
                checkDestinationCalendar: g.permissions.includes(
                  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
                ),
              }),
            );
            break;
          case "google-health": {
            await this.syncWorkoutTracking(g);
            const planner = this.plannerFor(g);
            const summary = (g.health?.recovery || g.health?.overviewActivity)
              ? await this.recovery().sync(auth, g.permissions, Date.now(),!!g.health?.recovery,!!g.health?.overviewActivity)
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
        if (g.kind !== "gmail" && !paused && !recoveryError && delay !== 1) g.lastSync = Date.now();
      } catch (err) {
        if (invalidGoogleGrant(err)) {
          this.cachedAuth = undefined;
          if (g.kind === "gmail") {
            await this.plannerFor(g).setMailConsent(null);
            await this.env.GMAIL_DIRECTORY.getByName(g.email).release(this.id);
            await this.releaseOldMailboxes();
          }
          if (g.kind === "google-calendar") await this.cancelDeletions(g);
          await this.reportExportPermission(g, false);
          await this.ctx.storage.transaction(async (tx) => {
            if (g.kind === "gmail") this.suggestions().clear();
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
      ...(kind === "gmail" && {
        mailComposeAuthorized: Boolean(g.permissions?.includes(gmailComposeScope)),
        mailCapabilities: this.effectiveMailCapabilities(g),
      }),
      kind,
    };
  }
  executeReviewed(command: ReviewedConnectorCommand, receiptId: string) {
    return this.run(async () => {
      const { kind, generation, account, action } = command;
      const key = "agent-receipt:" + receiptId;
      const isEmailOutbound = action.op === "createEmailDraft" || action.op === "sendEmailReply";
      const saved = !isEmailOutbound ? this.kv.get<"applied" | "awaiting-provider">(key) : undefined;
      if (saved) return saved;
      const current = this.reviewContext(kind);
      if (!current && action.op === "disconnectProvider") return "applied" as const;
      if (!current || current.generation !== generation || current.account !== account)
        throw new Error("The Google connection changed. Review the current account.");
      if (action.op === "disconnectProvider") {
        await this.closeConnection();
        return "applied" as const;
      }
      if (isEmailOutbound) {
        if (kind !== "gmail") throw new Error("Gmail connection required.");
        const existing = this.outbound().get(receiptId);
        if (existing?.status === "drafted" || existing?.status === "sent") {
          return "applied" as const;
        }
        const caps = current.mailCapabilities ?? defaultMailCapabilities;
        if (!current.mailComposeAuthorized) {
          throw new Error("Enable Gmail drafting in Settings → Agents first.");
        }
        if (action.op === "createEmailDraft" && !caps.draft) {
          throw new Error("Gmail drafting is disabled in Settings → Agents.");
        }
        if (action.op === "sendEmailReply" && !caps.send) {
          throw new Error("Sending email replies from 2do is disabled in Settings → Agents.");
        }
        this.outbound().enqueue(
          {
            opId: receiptId,
            kind: action.op === "createEmailDraft" ? "draft" : "send",
            account,
            generation,
            inboxItemId: receiptId,
            to: action.to,
            cc: action.cc,
            subject: action.subject,
            body: action.body,
            threadId: action.threadId,
            inReplyTo: action.inReplyTo,
            references: action.references,
            expectedThreadCount: action.expectedThreadCount,
            forceStaleThread: action.forceStaleThread,
          },
          Date.now(),
        );
        await this.wake();
        return "awaiting-provider" as const;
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
      if (result === "applied") this.trackRetention(key, 30 * day);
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

declare global {
  interface Env extends GoogleSecrets {
    WORKOS_CLIENT_ID?: string;
    WORKOS_API_KEY?: string;
    WORKOS_COOKIE_PASSWORD?: string;
    WORKOS_REDIRECT_URI?: string;
    WORKOS_ISSUER?: string;
  }
}
