import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { AgentConnections } from "./agent-connections.tsx";
import { Connections } from "./connections.tsx";

it("shows Fitbit workouts only on the connected Google Health card", () => {
  const client = new QueryClient();
  const key = ["planner", "connections", "google-health"];
  const status = {
    configured: true,
    account: "tracker@example.test",
    directions: { importEvents: false, exportEvents: false },
    error: null,
    lastSync: 1000,
  };
  client.setQueryData(key, status);
  client.setQueryData(
    [...key, "workouts"],
    [{ activity: "running", start: "2026-11-25T12:00:00Z", minutes: 28, km: 4.2 }],
  );
  const render = () =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <Connections />
      </QueryClientProvider>,
    );
  const html = render();
  const health = html.slice(html.indexOf('id="connection-google-health"'));
  expect(health).toContain("Google Health (Fitbit)");
  expect(health).toContain('href="/privacy/"');
  expect(health).toContain("4.2 km");
  expect(health).toContain("28 min");
  expect(health).not.toContain("Sync directions");
  expect(health).not.toContain("gmail-suggestions");
  client.setQueryData(key, { ...status, account: null });
  expect(render()).not.toContain("4.2 km");
});

it("shows Gmail search and agent permissions only in Agents settings", () => {
  const client = new QueryClient();
  client.setQueryData(["planner", "agent-connections", "gmail"], {
    configured: true,
    account: "search@example.test",
    reconnectRequired: false,
    error: null,
  });
  client.setQueryData(["planner", "connections", "gmail"], {
    configured: true,
    account: "intake@example.test",
    directions: { importEvents: false, exportEvents: false },
    mailSuggestions: true,
    lastSync: null,
    error: null,
  });
  client.setQueryData(["planner", "connections", "google-health"], {
    configured: true,
    account: "tracker@example.test",
    health: { recovery: true, chatRecovery: true, trackWorkouts: false },
    directions: { importEvents: false, exportEvents: false },
    lastSync: null,
    error: null,
  });
  const view = (content: React.ReactNode) =>
    renderToStaticMarkup(<QueryClientProvider client={client}>{content}</QueryClientProvider>);
  const platform = view(<Connections />);
  expect(platform).toContain("intake@example.test");
  expect(platform).not.toContain("search@example.test");
  expect(platform).not.toContain("Let Copilot read synced");
  const agents = view(<AgentConnections />);
  const dataAccessStart = agents.indexOf('<section aria-labelledby="agent-data-access">');
  expect(dataAccessStart).toBeGreaterThan(0);
  const connections = agents.slice(0, dataAccessStart);
  const dataAccess = agents.slice(dataAccessStart);
  expect(connections).toContain("search@example.test");
  expect(connections).toContain("Disconnect Gmail search");
  expect(connections).not.toContain("Fitbit recovery");
  expect(dataAccess).toContain("Gmail triage");
  expect(dataAccess).toContain("Inbox categories");
  expect(dataAccess).toContain("Primary");
  expect(dataAccess).toContain("Updates");
  expect(dataAccess).toContain("Promotions");
  expect(dataAccess).toContain("Custom Gmail labels");
  expect(dataAccess).toContain("Let Copilot read synced sleep, resting heart rate, and HRV");
  expect(agents).not.toContain("intake@example.test");
});
