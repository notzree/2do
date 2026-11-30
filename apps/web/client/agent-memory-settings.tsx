import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { paths } from "./openapi.d.ts";
import { api } from "./query.ts";

const memoryKey = ["planner", "agent-memory"];
type Memory = paths["/api/agents/memory"]["get"]["responses"][200]["content"]["application/json"];
type Preference = Memory["preferences"][number];
const labels: Record<Preference["topic"], string> = {
  schedule: "Scheduling",
  work: "Work habits",
  communication: "Communication",
  general: "General",
};

function PreferenceRow({ entry }: { entry: Preference }) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: async (text: string | null) => {
      const params = { path: { id: entry.id } };
      if (text === null) await api.DELETE("/api/agents/memory/{id}", { params });
      else await api.PATCH("/api/agents/memory/{id}", { params, body: { topic: entry.topic, text } });
    },
    onSuccess: async () => {
      setDraft(null);
      await client.invalidateQueries({ queryKey: memoryKey });
    },
  });
  return (
    <li className="connection-card">
      {draft === null ? (
        <>
          <p>{entry.text}</p>
          <small>{labels[entry.topic]} · {entry.source ? (entry.source.chat === "me" ? "Main" : "Side chat") : "Edited in Settings"}</small>
          <div className="connection-actions">
            <button type="button" disabled={mutation.isPending} onClick={() => setDraft(entry.text)}>Edit</button>
            <button type="button" disabled={mutation.isPending} onClick={() => mutation.mutate(null)}>Forget</button>
          </div>
        </>
      ) : (
        <form onSubmit={(event) => { event.preventDefault(); mutation.mutate(draft.trim()); }}>
          <label>
            Preference
            <input value={draft} onChange={(event) => setDraft(event.target.value)} required maxLength={240} />
          </label>
          <button type="submit" disabled={!draft.trim() || mutation.isPending}>Save</button>
          <button type="button" disabled={mutation.isPending} onClick={() => setDraft(null)}>Cancel</button>
        </form>
      )}
      {mutation.error && <p role="alert">{mutation.error.message}</p>}
    </li>
  );
}

export function AgentMemorySettings() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: memoryKey,
    queryFn: async () => (await api.GET("/api/agents/memory")).data!,
  });
  const change = useMutation({
    mutationFn: (automatic: boolean) => api.PUT("/api/agents/memory/settings", { body: { automatic } }),
    onSuccess: () => client.invalidateQueries({ queryKey: memoryKey }),
  });
  const error = query.error ?? change.error;
  return (
    <section aria-labelledby="agent-memory">
      <h2 id="agent-memory">Memory</h2>
      <p>Saved preferences are available in Main and side chats. To add one, tell Copilot what to remember.</p>
      <label>
        <input type="checkbox" checked={query.data?.automatic ?? false} disabled={!query.data || change.isPending}
          onChange={(event) => change.mutate(event.target.checked)} />
        Automatically save standing preferences I state in chat
      </label>
      {query.isPending && <p role="status">Loading saved preferences…</p>}
      {error && <p role="alert">{error.message}</p>}
      {query.data && (query.data.preferences.length ? (
        <ul aria-label="Saved preferences">
          {query.data.preferences.map((entry) => <PreferenceRow key={entry.id} entry={entry} />)}
        </ul>
      ) : <p>No preferences saved yet.</p>)}
    </section>
  );
}
