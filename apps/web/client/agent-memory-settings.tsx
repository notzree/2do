import { eventDefinitions } from "@2do/api/agent-events";
import { HandlingChatLink } from "./handling-chat-link.tsx";
import { memoryKey } from "./email-playbook-settings.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { paths } from "./openapi.d.ts";
import { api } from "./query.ts";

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

type Handling = Memory["handling"][number];

function HandlingNote({ entry }: { entry: Handling }) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<{text:string; revision:number} | null>(null);
  const save = useMutation({
    mutationFn: (body: {text:string; revision:number}) => api.PUT("/api/agents/memory/handling/{event}", {
      params: {path:{event:entry.event}}, body,
    }),
    onSuccess: () => { setDraft(null); return client.invalidateQueries({queryKey:memoryKey}); },
    onError: () => client.invalidateQueries({queryKey:memoryKey}),
  });
  const changed = draft && draft.revision !== entry.revision;
  return <div className="connection-card">
    <h3>{eventDefinitions[entry.event].label}</h3>
    {draft ? <form onSubmit={e => { e.preventDefault(); save.mutate(draft); }}>
      <label>Standing instructions
        <textarea value={draft.text} rows={4} maxLength={6000}
          onChange={e => setDraft({...draft,text:e.target.value})} />
      </label>
      {changed && <p role="alert">These instructions changed elsewhere. Cancel to see the latest version.</p>}
      <button type="submit" disabled={!!changed || save.isPending}>Save</button>
      <button type="button" onClick={() => {save.reset();setDraft(null);}}>Cancel</button>
    </form> : <>
      {entry.text ? <p style={{whiteSpace:"pre-wrap"}}>{entry.text}</p> :
        <p>Tell Main what to surface, digest, or ignore.</p>}
      <div className="connection-actions">
        <HandlingChatLink event={entry.event}>Discuss in Main</HandlingChatLink>
        <button type="button" onClick={() => setDraft({text:entry.text, revision:entry.revision})}>
          {entry.text ? "Edit instructions" : "Write instructions"}
        </button>
      </div>
    </>}
    {save.error && <p role="alert">{save.error.message}</p>}
  </div>;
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
      {query.data && (
        <p className="email-memory-summary">
          Email Playbook in Memory: {query.data.emailPlaybook.rules.filter((r) => r.enabled).length} active rules ·{" "}
          {query.data.emailPlaybook.mutedSenders.length} muted senders ·{" "}
          <a href="#email-playbook">Manage Email Playbook</a>
        </p>
      )}
      {query.data && <HandlingNote entry={query.data.handling?.find(h => h.event === "email.received") ??
        {event:"email.received",revision:0,text:"",source:null}} />}
      {query.data?.handling?.filter(h => h.event !== "email.received" && h.text).map(h => <HandlingNote key={h.event} entry={h} />)}
      {query.data && (query.data.preferences.length ? (
        <ul aria-label="Saved preferences">
          {query.data.preferences.map((entry) => <PreferenceRow key={entry.id} entry={entry} />)}
        </ul>
      ) : null)}
    </section>
  );
}
