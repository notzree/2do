import { useState } from "react";
import { HandlingChatLink } from "./handling-chat-link.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  defaultEmailFilterConfig,
  defaultGmailTriageFilter,
  defaultMailCapabilities,
  legacyFilterToConfig,
  type EmailCategory,
  type EmailFilterConfig,
  type HealthOptions,
  type MailCapabilities,
} from "@2do/api/connectors";
import { connectionKey, useConnection } from "./connection-query.ts";
import { api } from "./query.ts";

function focusConnection(target: HTMLElement | null) {
  if (target && location.hash === "#" + target.id) {
    target.scrollIntoView({ block: "center" });
    target.focus({ preventScroll: true });
  }
}

const gmailAgentKey = ["planner", "agent-connections", "gmail"];
const gmailAgentPath = "/api/connections/gmail/agent";

function GmailAgentConnection() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: gmailAgentKey,
    queryFn: async () => (await api.GET(gmailAgentPath)).data!,
  });
  const change = useMutation({
    mutationFn: async (action: "connect" | "disconnect") => {
      if (action === "disconnect") {
        await api.DELETE(gmailAgentPath);
        return;
      }
      const { data } = await api.POST("/api/connections/gmail/agent/authorize");
      if (!data) throw new Error("Could not start Google sign-in.");
      window.location.assign(data.url);
    },
    onSettled: () => client.invalidateQueries({ queryKey: gmailAgentKey }),
  });
  const status = query.data;
  const error = change.error?.message ?? query.error?.message ?? status?.error;
  return (
    <section className="connection-card" id="connection-gmail-agent" ref={focusConnection} tabIndex={-1}>
      <h3>Gmail search</h3>
      <p>Use a separate Google connection to let Copilot search Gmail when you ask in Main.</p>
      {status?.account && <p><strong>{status.account}</strong></p>}
      {status?.configured && status.account && !status.reconnectRequired && <p>Gmail search available in Main.</p>}
      {query.isPending && <p role="status">Checking connection…</p>}
      <div className="connection-actions">
        <button type="button" disabled={!status?.configured || change.isPending} onClick={() => change.mutate("connect")}>
          {status?.account ? "Reconnect Gmail search" : "Connect Gmail search"}
        </button>
        {status?.account && (
          <button type="button" disabled={change.isPending} onClick={() => change.mutate("disconnect")}>
            Disconnect Gmail search
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

const gmailCategoryOptions: ReadonlyArray<{
  key: EmailCategory;
  label: string;
  description: string;
}> = [
  { key: "primary", label: "Primary", description: "Personal and direct conversations" },
  { key: "updates", label: "Updates", description: "Flight alerts, receipts, bills and calendar notices" },
  { key: "social", label: "Social", description: "Social networks and community mentions" },
  { key: "forums", label: "Forums", description: "Mailing lists and group threads" },
  { key: "promotions", label: "Promotions", description: "Marketing, deals and newsletters" },
];

function GmailTriage() {
  const client = useQueryClient();
  const query = useConnection("gmail");
  const [labelsOpen, setLabelsOpen] = useState(false);
  const status = query.data;
  const connected = Boolean(status?.account && !status.reconnectRequired);
  const filterConfig: EmailFilterConfig = status?.mailFilterConfig
    ? { ...defaultEmailFilterConfig, ...status.mailFilterConfig }
    : legacyFilterToConfig(status?.mailFilter ?? defaultGmailTriageFilter);
  const mailCaps: MailCapabilities = status?.mailCapabilities
    ? { ...defaultMailCapabilities, ...status.mailCapabilities }
    : defaultMailCapabilities;

  const filter = useMutation({
    mutationFn: (body: EmailFilterConfig) => api.PUT("/api/connections/gmail/filter", { body }),
    onSuccess: () => client.invalidateQueries({ queryKey: connectionKey("gmail") }),
  });
  const capabilities = useMutation({
    mutationFn: async (next: MailCapabilities) => {
      const { data } = await api.PUT("/api/connections/gmail/capabilities", { body: next });
      if (data?.authorized) return data;
      const auth = await api.POST("/api/connections/{kind}/authorize", {
        params: { path: { kind: "gmail" } },
        body: next,
      });
      if (!auth.data?.url) throw new Error("Could not start Google compose authorization.");
      window.location.assign(auth.data.url);
      return null;
    },
    onSuccess: () => client.invalidateQueries({ queryKey: connectionKey("gmail") }),
  });
  const labelsQuery = useQuery({
    queryKey: [...connectionKey("gmail"), "labels"],
    enabled: connected && labelsOpen,
    queryFn: async () => (await api.GET("/api/connections/gmail/labels")).data ?? [],
  });
  const refreshLabels = useMutation({
    mutationFn: async () =>
      (await api.GET("/api/connections/gmail/labels", { params: { query: { refresh: "true" } } }))
        .data ?? [],
    onSuccess: (labels) => client.setQueryData([...connectionKey("gmail"), "labels"], labels),
  });
  const change = useMutation({
    mutationFn: (enabled: boolean) => api.PUT("/api/connections/gmail/suggestions", { body: { enabled } }),
    onSuccess: () => client.invalidateQueries({ queryKey: connectionKey("gmail") }),
  });
  const error = change.error?.message ?? capabilities.error?.message ?? query.error?.message;

  function updateCategory(key: EmailCategory, checked: boolean) {
    filter.mutate({
      ...filterConfig,
      categories: { ...filterConfig.categories, [key]: checked },
    });
  }

  function updateLabelRule(labelId: string, mode: "default" | "include" | "exclude") {
    const includeLabels = filterConfig.includeLabels.filter((id) => id !== labelId);
    const excludeLabels = filterConfig.excludeLabels.filter((id) => id !== labelId);
    if (mode === "include") includeLabels.push(labelId);
    if (mode === "exclude") excludeLabels.push(labelId);
    filter.mutate({ ...filterConfig, includeLabels, excludeLabels });
  }

  const labelSummaryParts = [
    filterConfig.includeLabels.length ? `${filterConfig.includeLabels.length} included` : "",
    filterConfig.excludeLabels.length ? `${filterConfig.excludeLabels.length} excluded` : "",
  ].filter(Boolean);

  return (
    <section className="connection-card" id="gmail-suggestions" ref={focusConnection} tabIndex={-1}>
      <h3>Gmail triage</h3>
      <p><HandlingChatLink event="email.received">Tell Main how to handle incoming email</HandlingChatLink>. Your instructions are saved in Memory.</p>
      {connected ? (
        <label>
          <input type="checkbox" checked={!!status?.mailSuggestions} disabled={change.isPending}
            onChange={(event) => change.mutate(event.target.checked)} />
          Let Copilot triage new arrivals and message me in Main
        </label>
      ) : status && <p>Connect Gmail in Connections to triage new arrivals.</p>}
      {connected && (
        <>
          <fieldset disabled={capabilities.isPending}>
            <legend>Drafting &amp; replying</legend>
            <label>
              <input
                type="checkbox"
                checked={mailCaps.draft}
                onChange={(e) => capabilities.mutate({ ...mailCaps, draft: e.target.checked })}
              />
              <span>
                <strong>Save Gmail drafts</strong> — let Copilot create unsent threaded drafts (incremental Google permission)
              </span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={mailCaps.send}
                onChange={(e) => capabilities.mutate({ ...mailCaps, send: e.target.checked })}
              />
              <span>
                <strong>Propose replies to send</strong> — let Copilot prepare replies you review and approve before sending
              </span>
            </label>
          </fieldset>
          <fieldset disabled={filter.isPending}>
            <legend>Inbox categories</legend>
            {gmailCategoryOptions.map(({ key, label, description }) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={filterConfig.categories[key]}
                  onChange={(e) => updateCategory(key, e.target.checked)}
                />
                <span>
                  <strong>{label}</strong> — {description}
                </span>
              </label>
            ))}
          </fieldset>
          <fieldset disabled={filter.isPending}>
            <legend>Noise guards</legend>
            <label>
              <input
                type="checkbox"
                checked={filterConfig.skipSentBySelf}
                onChange={(e) => filter.mutate({ ...filterConfig, skipSentBySelf: e.target.checked })}
              />
              Skip messages I sent myself
            </label>
            <label>
              <input
                type="checkbox"
                checked={filterConfig.skipAutomatedBulk}
                onChange={(e) => filter.mutate({ ...filterConfig, skipAutomatedBulk: e.target.checked })}
              />
              Skip automated mailing-list and out-of-office bulk mail
            </label>
          </fieldset>
          <details onToggle={(e) => setLabelsOpen((e.currentTarget as HTMLDetailsElement).open)}>
            <summary>
              Custom Gmail labels{labelSummaryParts.length ? ` · ${labelSummaryParts.join(", ")}` : ""}
            </summary>
            <p>Included labels enter triage even if their category is off. Excluded labels are always skipped.</p>
            <button
              type="button"
              disabled={refreshLabels.isPending}
              onClick={() => refreshLabels.mutate()}
            >
              {refreshLabels.isPending ? "Refreshing…" : "Refresh labels"}
            </button>
            {labelsQuery.isPending && <p role="status">Loading Gmail labels…</p>}
            {(labelsQuery.error || refreshLabels.error) && (
              <p role="alert">{(labelsQuery.error ?? refreshLabels.error)?.message}</p>
            )}
            {labelsQuery.data && (labelsQuery.data.length ? (
              <div className="gmail-label-rules">
                {labelsQuery.data.map((label) => {
                  const mode = filterConfig.excludeLabels.includes(label.id)
                    ? "exclude"
                    : filterConfig.includeLabels.includes(label.id)
                      ? "include"
                      : "default";
                  return (
                    <label key={label.id}>
                      <span>{label.name}</span>
                      <select
                        aria-label={`Label rule for ${label.name}`}
                        value={mode}
                        disabled={filter.isPending}
                        onChange={(e) =>
                          updateLabelRule(label.id, e.target.value as "default" | "include" | "exclude")
                        }
                      >
                        <option value="default">Default</option>
                        <option value="include">Always include</option>
                        <option value="exclude">Always exclude</option>
                      </select>
                    </label>
                  );
                })}
              </div>
            ) : (
              <p>No custom Gmail labels found.</p>
            ))}
          </details>
        </>
      )}
      {filter.error && <p role="alert">{filter.error.message}</p>}
      {status?.mailAnalysisRetry && <p role="status">
        {status.mailAnalysisRetry.quota ? "Workers AI reached its daily limit." : "Email analysis is retrying."}
        {" "}{status.mailAnalysisRetry.pending} queued. Next attempt {new Date(status.mailAnalysisRetry.at).toLocaleString()}.
      </p>}
      {status?.error && <p role="alert">{status.error}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function RecoveryAccess() {
  const client = useQueryClient();
  const query = useConnection("google-health");
  const health = query.data?.health;
  const change = useMutation({
    mutationFn: (options: HealthOptions) => api.PUT("/api/connections/google-health/options", { body: options }),
    onSuccess: () => client.invalidateQueries({ queryKey: connectionKey("google-health") }),
  });
  const error = change.error?.message ?? query.error?.message;
  return (
    <section className="connection-card">
      <h3>Fitbit recovery</h3>
      <p>Fitbit sync is managed in Connections. Copilot reads Fitbit workouts through the planner tasks they’re recorded on.</p>
      {query.data?.account && !query.data.reconnectRequired && health?.recovery ? (
        <label>
          <input type="checkbox" checked={health.chatRecovery} disabled={change.isPending}
            onChange={(event) => change.mutate({ ...health, chatRecovery: event.target.checked })} />
          Let Copilot read synced sleep, resting heart rate, and HRV
        </label>
      ) : query.data && <p>Enable Fitbit recovery in Connections to share it with Copilot.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function AgentConnections() {
  return (
    <>
      <section aria-labelledby="agent-connections">
        <h2 id="agent-connections">Agent connections</h2>
        <GmailAgentConnection />
      </section>
      <section aria-labelledby="agent-data-access">
        <h2 id="agent-data-access">Data access</h2>
        <GmailTriage />
        <RecoveryAccess />
      </section>
    </>
  );
}
