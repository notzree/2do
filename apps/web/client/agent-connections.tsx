import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { HealthOptions } from "@2do/api/connectors";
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

function GmailTriage() {
  const client = useQueryClient();
  const query = useConnection("gmail");
  const change = useMutation({
    mutationFn: (enabled: boolean) => api.PUT("/api/connections/gmail/suggestions", { body: { enabled } }),
    onSuccess: () => client.invalidateQueries({ queryKey: connectionKey("gmail") }),
  });
  const status = query.data;
  const error = change.error?.message ?? query.error?.message;
  return (
    <section className="connection-card" id="gmail-suggestions" ref={focusConnection} tabIndex={-1}>
      <h3>Gmail triage</h3>
      {status?.account && !status.reconnectRequired ? (
        <label>
          <input type="checkbox" checked={!!status.mailSuggestions} disabled={change.isPending}
            onChange={(event) => change.mutate(event.target.checked)} />
          Let Copilot triage new arrivals and message me in Main
        </label>
      ) : status && <p>Connect Gmail in Connections to triage new arrivals.</p>}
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
