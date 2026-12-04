import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import type { EmailCategory } from "@2do/api/connectors";
import type { EmailPlaybookRule, EmailRuleAction } from "@2do/api/agent-memory";
import { HandlingChatLink } from "./handling-chat-link.tsx";
import type { paths } from "./openapi.d.ts";
import { api } from "./query.ts";

export const memoryKey = ["planner", "agent-memory"] as const;

type Memory = paths["/api/agents/memory"]["get"]["responses"][200]["content"]["application/json"];
type PlaybookRule = Memory["emailPlaybook"]["rules"][number];
type UpsertRuleBody =
  paths["/api/agents/memory/email-playbook/rules"]["post"]["requestBody"]["content"]["application/json"];

const actionLabels: Record<EmailRuleAction, string> = {
  quiet: "Stay quiet",
  digest: "Daily digest",
  notify_now: "Notify immediately",
  react: "React in planner",
  draft_reply: "Draft reply",
  propose_send: "Propose reply to send",
  ask: "Always ask",
};

const categoryLabels: Record<EmailCategory, string> = {
  primary: "Primary",
  updates: "Updates",
  social: "Social",
  forums: "Forums",
  promotions: "Promotions",
};

const prefTopicLabels: Record<"schedule" | "work" | "communication", string> = {
  schedule: "Scheduling",
  work: "Work",
  communication: "Communication",
};

function summarizeTrigger(rule: PlaybookRule): string {
  const parts: string[] = [];
  if (rule.match.senders?.length) parts.push(`From ${rule.match.senders.join(", ")}`);
  if (rule.match.categories?.length) {
    parts.push(
      `In ${rule.match.categories.map((c) => categoryLabels[c] ?? c).join(", ")}`,
    );
  }
  if (rule.match.labels?.length) parts.push(`Label ${rule.match.labels.join(", ")}`);
  if (rule.match.subjectContains?.length) {
    parts.push(`Subject contains “${rule.match.subjectContains.join("”, “")}”`);
  }
  if (rule.match.semanticCondition) parts.push(`When: ${rule.match.semanticCondition}`);
  return parts.join(" · ") || "Matches email";
}

function splitCsv(raw: string): string[] {
  return [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
}

function RuleEditorForm({
  initial,
  revision,
  busy,
  onCancel,
  onSave,
}: {
  initial?: PlaybookRule;
  revision: number;
  busy: boolean;
  onCancel: () => void;
  onSave: (body: {
    id?: string;
    label: string;
    enabled: boolean;
    priority: number;
    match: EmailPlaybookRule["match"];
    action: EmailRuleAction;
    instruction: string;
    expectedRevision: number;
  }) => void;
}) {
  const [label, setLabel] = useState(initial?.label ?? "");
  const [senders, setSenders] = useState(initial?.match.senders?.join(", ") ?? "");
  const [subjectContains, setSubjectContains] = useState(
    initial?.match.subjectContains?.join(", ") ?? "",
  );
  const [categories, setCategories] = useState<EmailCategory[]>(
    (initial?.match.categories as EmailCategory[] | undefined) ?? [],
  );
  const [semanticCondition, setSemanticCondition] = useState(
    initial?.match.semanticCondition ?? "",
  );
  const [action, setAction] = useState<EmailRuleAction>(initial?.action ?? "digest");
  const [priority, setPriority] = useState(String(initial?.priority ?? 50));
  const [instruction, setInstruction] = useState(initial?.instruction ?? "");
  const [formError, setFormError] = useState("");

  function toggleCategory(cat: EmailCategory, checked: boolean) {
    setCategories((prev) => (checked ? [...new Set([...prev, cat])] : prev.filter((c) => c !== cat)));
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const senderList = splitCsv(senders);
    const subjectList = splitCsv(subjectContains);
    const semantic = semanticCondition.trim();
    if (!label.trim()) {
      setFormError("Add a short name for this rule.");
      return;
    }
    if (!senderList.length && !subjectList.length && !categories.length && !semantic) {
      setFormError("Add at least one match condition (sender, subject, category, or topic).");
      return;
    }
    setFormError("");
    const parsedPriority = Math.max(0, Math.min(100, Number.parseInt(priority, 10) || 50));
    onSave({
      ...(initial ? { id: initial.id } : {}),
      label: label.trim(),
      enabled: initial?.enabled ?? true,
      priority: parsedPriority,
      match: {
        ...(senderList.length ? { senders: senderList } : {}),
        ...(subjectList.length ? { subjectContains: subjectList } : {}),
        ...(categories.length ? { categories } : {}),
        ...(semantic ? { semanticCondition: semantic } : {}),
      },
      action,
      instruction: instruction.trim(),
      expectedRevision: revision,
    });
  }

  return (
    <form className="email-playbook-form" onSubmit={submit}>
      <label>
        Rule name
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="e.g. Interview prep or Receipts"
          maxLength={120}
          required
        />
      </label>
      <label>
        From sender or @domain (optional, comma-separated)
        <input
          value={senders}
          onChange={(e) => setSenders(e.target.value)}
          placeholder="e.g. priya@acme.com, @stripe.com"
        />
      </label>
      <label>
        Subject contains (optional, comma-separated)
        <input
          value={subjectContains}
          onChange={(e) => setSubjectContains(e.target.value)}
          placeholder="e.g. receipt, invoice"
        />
      </label>
      <label>
        Topic or semantic condition (optional, evaluated in Tier 1 Clef)
        <input
          value={semanticCondition}
          onChange={(e) => setSemanticCondition(e.target.value)}
          placeholder="e.g. Interview invitation or recruiter outreach"
          maxLength={300}
        />
      </label>
      <fieldset>
        <legend>Categories (optional)</legend>
        {(Object.keys(categoryLabels) as EmailCategory[]).map((cat) => (
          <label key={cat}>
            <input
              type="checkbox"
              checked={categories.includes(cat)}
              onChange={(e) => toggleCategory(cat, e.target.checked)}
            />
            {categoryLabels[cat]}
          </label>
        ))}
      </fieldset>
      <label>
        Action
        <select
          value={action}
          onChange={(e) => setAction(e.target.value as EmailRuleAction)}
        >
          {(Object.keys(actionLabels) as EmailRuleAction[]).map((key) => (
            <option key={key} value={key}>
              {actionLabels[key]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Priority (0–100, higher wins)
        <input
          type="number"
          min={0}
          max={100}
          value={priority}
          onChange={(e) => setPriority(e.target.value)}
        />
      </label>
      <label>
        Custom instruction (optional)
        <textarea
          rows={2}
          maxLength={1000}
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder="e.g. Propose a prep task due the day before"
        />
      </label>
      {formError && <p role="alert">{formError}</p>}
      <div className="connection-actions">
        <button type="submit" disabled={busy}>
          {initial ? "Save rule" : "Add rule"}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function EmailPlaybookSettings() {
  const client = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [muteInput, setMuteInput] = useState("");

  const query = useQuery({
    queryKey: memoryKey,
    queryFn: async () => (await api.GET("/api/agents/memory")).data!,
  });

  const invalidate = () => client.invalidateQueries({ queryKey: memoryKey });

  const upsert = useMutation({
    mutationFn: (body: UpsertRuleBody) =>
      api.POST("/api/agents/memory/email-playbook/rules", { body }),
    onSuccess: () => {
      setAdding(false);
      setEditingId(null);
      return invalidate();
    },
    onError: () => invalidate(),
  });

  const remove = useMutation({
    mutationFn: ({ id, revision }: { id: string; revision: number }) =>
      api.DELETE("/api/agents/memory/email-playbook/rules/{id}", {
        params: { path: { id }, query: { revision } },
      }),
    onSettled: () => invalidate(),
  });

  const mute = useMutation({
    mutationFn: (sender: string) =>
      api.POST("/api/agents/memory/email-playbook/muted", { body: { sender } }),
    onSuccess: () => {
      setMuteInput("");
      return invalidate();
    },
  });

  const unmute = useMutation({
    mutationFn: (sender: string) =>
      api.DELETE("/api/agents/memory/email-playbook/muted", {
        params: { query: { sender } },
      }),
    onSettled: () => invalidate(),
  });

  const dismissSuggestion = useMutation({
    mutationFn: (sender: string) =>
      api.POST("/api/agents/memory/email-playbook/suggestions/dismiss", { body: { sender } }),
    onSettled: () => invalidate(),
  });

  const playbook = query.data?.emailPlaybook;
  const rules = playbook?.rules ?? [];
  const mutedSenders = playbook?.mutedSenders ?? [];
  const suggestedMutes = playbook?.suggestedMutes ?? [];
  const revision = playbook?.revision ?? 0;

  const linkedPrefs = (query.data?.preferences ?? []).filter(
    (p): p is Memory["preferences"][number] & { topic: "schedule" | "work" | "communication" } =>
      p.topic === "schedule" || p.topic === "work" || p.topic === "communication",
  );

  const busy =
    upsert.isPending || remove.isPending || mute.isPending || unmute.isPending || dismissSuggestion.isPending;
  const error =
    upsert.error ?? remove.error ?? mute.error ?? unmute.error ?? dismissSuggestion.error ?? query.error;

  return (
    <section aria-labelledby="email-playbook" id="email-playbook" className="connection-card">
      <div className="email-playbook-head">
        <div>
          <h2 id="email-playbook">Email Playbook</h2>
          <p>
            Structured rules and muted senders stored in Memory. Deterministic rules and muted senders
            run before AI inference; semantic conditions run in the fast classifier.
          </p>
        </div>
        <div className="connection-actions">
          <HandlingChatLink event="email.received">Tell Main how to handle email</HandlingChatLink>
          {!adding && (
            <button type="button" disabled={busy || !playbook} onClick={() => { setEditingId(null); setAdding(true); }}>
              + Add rule
            </button>
          )}
        </div>
      </div>

      {query.isPending && <p role="status">Loading Email Playbook…</p>}
      {error && <p role="alert">{error.message}</p>}

      {suggestedMutes.length > 0 && (
        <div className="email-mute-suggestions" role="region" aria-label="Suggested muted senders">
          <h3>Suggested mutes</h3>
          {suggestedMutes.map((item) => (
            <div key={item.sender} className="email-mute-suggestion">
              <span>
                You’ve dismissed {item.dismissals} emails from <strong>{item.sender}</strong>. Quiet future emails?
              </span>
              <div className="connection-actions">
                <button type="button" disabled={busy} onClick={() => mute.mutate(item.sender)}>
                  Mute sender
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => dismissSuggestion.mutate(item.sender)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {adding && playbook && (
        <RuleEditorForm
          revision={revision}
          busy={upsert.isPending}
          onCancel={() => setAdding(false)}
          onSave={(body) => upsert.mutate(body)}
        />
      )}

      {playbook && (
        <div className="email-playbook-rules">
          <h3>Active rules</h3>
          {rules.length === 0 ? (
            <p>No structured email rules yet. Add a rule above or tell Main what to ignore, digest, or act on.</p>
          ) : (
            <ul aria-label="Email playbook rules">
              {rules.map((rule) => (
                <li key={rule.id} className="email-playbook-rule">
                  {editingId === rule.id ? (
                    <RuleEditorForm
                      initial={rule}
                      revision={revision}
                      busy={upsert.isPending}
                      onCancel={() => setEditingId(null)}
                      onSave={(body) => upsert.mutate(body)}
                    />
                  ) : (
                    <>
                      <div className="email-playbook-rule-head">
                        <label>
                          <input
                            type="checkbox"
                            checked={rule.enabled}
                            disabled={busy}
                            onChange={(e) =>
                              upsert.mutate({
                                id: rule.id,
                                label: rule.label,
                                enabled: e.target.checked,
                                priority: rule.priority,
                                match: rule.match,
                                action: rule.action,
                                instruction: rule.instruction,
                                expectedRevision: revision,
                              })
                            }
                          />
                          <strong>{rule.label}</strong>
                        </label>
                        <span className="email-rule-badge">{actionLabels[rule.action]}</span>
                        <small>
                          Priority {rule.priority ?? 50}
                          {(rule.hitCount ?? 0) > 0 ? ` · Matched ${rule.hitCount}×` : ""}
                        </small>
                      </div>
                      <p>{summarizeTrigger(rule)}</p>
                      {rule.instruction && <p className="email-rule-instruction">{rule.instruction}</p>}
                      <div className="connection-actions">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setAdding(false);
                            setEditingId(rule.id);
                          }}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => remove.mutate({ id: rule.id, revision })}
                        >
                          Delete
                        </button>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {playbook && (
        <div className="email-muted-senders">
          <h3>Muted senders &amp; domains</h3>
          <p>Emails from muted addresses or @domains drop immediately before any AI runs.</p>
          {mutedSenders.length > 0 && (
            <ul className="email-playbook-chips" aria-label="Muted senders">
              {mutedSenders.map((sender) => (
                <li key={sender} className="email-chip">
                  <span>{sender}</span>
                  <button
                    type="button"
                    aria-label={`Unmute ${sender}`}
                    disabled={busy}
                    onClick={() => unmute.mutate(sender)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form
            className="email-mute-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (muteInput.trim()) mute.mutate(muteInput.trim());
            }}
          >
            <input
              aria-label="Mute sender or domain"
              value={muteInput}
              onChange={(e) => setMuteInput(e.target.value)}
              placeholder="news@vendor.com or @substack.com"
            />
            <button type="submit" disabled={busy || !muteInput.trim()}>
              Mute
            </button>
          </form>
        </div>
      )}

      {linkedPrefs.length > 0 && (
        <div className="email-linked-memory">
          <h3>Linked Memory preferences</h3>
          <p>
            Email reactions also respect your saved scheduling, work, and communication preferences in{" "}
            <a href="#agent-memory">Memory</a>.
          </p>
          <ul className="email-playbook-chips" aria-label="Linked general preferences">
            {linkedPrefs.slice(0, 8).map((pref) => (
              <li key={pref.id} className="email-chip">
                <strong>{prefTopicLabels[pref.topic]}:</strong> {pref.text}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
