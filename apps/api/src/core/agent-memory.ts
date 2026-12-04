import {
  agentEventKind,
  eventDefinitions,
  handlingChange,
  type AgentEventKind,
  type HandlingChange,
} from "../interfaces/agent-events.ts";
import {
  emailPlaybookRuleInput,
  normalizeSenderPattern,
  preferenceInput,
  type AgentPreference,
  type EmailPlaybookRule,
  type EmailPlaybookRuleInput,
  type EmailPlaybookState,
  type HandlingMemory,
  type MemorySource,
  type MemoryTopic,
  type PreferenceInput,
  type SuggestedMute,
} from "../interfaces/agent-memory.ts";
import { PlannerError } from "./planner-error.ts";

const key = "copilot:memory";
const maxPreferences = 80;
const maxEmailPlaybookRules = 40;
const maxMutedSenders = 200;

type StoredEmailPlaybook = {
  revision: number;
  rules: EmailPlaybookRule[];
  mutedSenders: string[];
};

type State = {
  automatic: boolean;
  preferences: AgentPreference[];
  processed: string[];
  handling?: Partial<Record<AgentEventKind, HandlingMemory>>;
  emailPlaybook?: StoredEmailPlaybook;
};

export type EmailMemoryContext = {
  playbookRules: EmailPlaybookRule[];
  mutedSenders: string[];
  standingPolicy: string;
  communicationPrefs: string[];
  schedulePrefs: string[];
  workPrefs: string[];
};

const normalize = (text: string) => text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const words = (text: string) => new Set(normalize(text).match(/[\p{L}\p{N}]{3,}/gu) ?? []);

function sortPlaybookRules(rules: EmailPlaybookRule[]): EmailPlaybookRule[] {
  return [...rules].sort(
    (a, b) =>
      b.priority - a.priority ||
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.id.localeCompare(b.id),
  );
}

function emptyPlaybook(): StoredEmailPlaybook {
  return { revision: 0, rules: [], mutedSenders: [] };
}

export class AgentMemory {
  constructor(private readonly kv: DurableObjectStorage["kv"]) {}

  private load(): State {
    return this.kv.get<State>(key) ?? { automatic: false, preferences: [], processed: [] };
  }

  private ensurePlaybook(state: State): StoredEmailPlaybook {
    if (!state.emailPlaybook) state.emailPlaybook = emptyPlaybook();
    return state.emailPlaybook;
  }

  read(suggestedMutes: SuggestedMute[] = []) {
    const state = this.load();
    return {
      automatic: state.automatic,
      preferences: state.preferences,
      handling: Object.values(state.handling ?? {}),
      emailPlaybook: this.emailPlaybook(suggestedMutes),
    };
  }

  emailPlaybook(suggestedMutes: SuggestedMute[] = []): EmailPlaybookState {
    const playbook = this.load().emailPlaybook ?? emptyPlaybook();
    const mutedSet = new Set(playbook.mutedSenders);
    return {
      revision: playbook.revision,
      rules: sortPlaybookRules(playbook.rules),
      mutedSenders: [...playbook.mutedSenders],
      suggestedMutes: suggestedMutes.filter((s) => !mutedSet.has(s.sender.toLowerCase())),
    };
  }

  emailContext(): EmailMemoryContext {
    const state = this.load();
    const playbook = state.emailPlaybook ?? emptyPlaybook();
    const prefsByTopic = (topic: MemoryTopic) =>
      state.preferences.filter((p) => p.topic === topic).map((p) => p.text);
    return {
      playbookRules: sortPlaybookRules(playbook.rules).filter((r) => r.enabled),
      mutedSenders: [...playbook.mutedSenders],
      standingPolicy: state.handling?.["email.received"]?.text ?? "",
      communicationPrefs: prefsByTopic("communication"),
      schedulePrefs: prefsByTopic("schedule"),
      workPrefs: prefsByTopic("work"),
    };
  }

  upsertEmailRule(
    rawInput: EmailPlaybookRuleInput,
    source: MemorySource | null = null,
  ): { revision: number; rule: EmailPlaybookRule } {
    const parsed = emailPlaybookRuleInput.parse(rawInput);
    const { expectedRevision, ...input } = parsed;
    const state = this.load();
    const playbook = this.ensurePlaybook(state);

    const normalizedSenders = input.match.senders
      ?.map((s) => normalizeSenderPattern(s))
      .filter((s): s is string => Boolean(s));
    if (input.match.senders?.length && !normalizedSenders?.length) {
      throw new PlannerError(400, "Provide a valid email address or @domain for sender rules.");
    }
    const match = {
      ...(normalizedSenders?.length ? { senders: [...new Set(normalizedSenders)] } : {}),
      ...(input.match.labels?.length ? { labels: [...new Set(input.match.labels)] } : {}),
      ...(input.match.categories?.length
        ? { categories: [...new Set(input.match.categories)] }
        : {}),
      ...(input.match.subjectContains?.length
        ? { subjectContains: [...new Set(input.match.subjectContains)] }
        : {}),
      ...(input.match.semanticCondition ? { semanticCondition: input.match.semanticCondition } : {}),
    };

    const receipt = source
      ? ["email-rule", input.id ?? normalize(input.label), source.chat, source.submission].join("/")
      : undefined;
    if (receipt && state.processed.includes(receipt)) {
      const replay =
        (input.id && playbook.rules.find((r) => r.id === input.id)) ??
        playbook.rules.find((r) => normalize(r.label) === normalize(input.label));
      if (replay) return { revision: playbook.revision, rule: replay };
    }

    if (expectedRevision !== undefined && playbook.revision !== expectedRevision) {
      throw new PlannerError(
        409,
        "Email playbook changed elsewhere. Read the latest rules before saving.",
      );
    }

    const existing = input.id
      ? playbook.rules.find((r) => r.id === input.id)
      : undefined;
    if (input.id && !existing) {
      throw new PlannerError(404, "Email playbook rule not found.");
    }
    if (!existing && playbook.rules.length >= maxEmailPlaybookRules) {
      throw new PlannerError(
        409,
        `Email playbook is full (${maxEmailPlaybookRules} rules). Delete an old rule first.`,
      );
    }

    const nowIso = new Date().toISOString();
    const rule: EmailPlaybookRule = {
      id: existing?.id ?? crypto.randomUUID(),
      label: input.label,
      enabled: input.enabled ?? existing?.enabled ?? true,
      priority: input.priority ?? existing?.priority ?? 50,
      match,
      action: input.action,
      instruction: input.instruction ?? existing?.instruction ?? "",
      hitCount: existing?.hitCount ?? 0,
      lastMatchedAt: existing?.lastMatchedAt ?? null,
      source: source ?? null,
      updatedAt: nowIso,
    };

    playbook.rules = sortPlaybookRules([
      rule,
      ...playbook.rules.filter((r) => r.id !== rule.id),
    ]);
    playbook.revision += 1;
    this.record(state, receipt);
    return { revision: playbook.revision, rule };
  }

  deleteEmailRule(id: string, expectedRevision?: number): { revision: number; removed: boolean } {
    const state = this.load();
    const playbook = this.ensurePlaybook(state);
    if (expectedRevision !== undefined && playbook.revision !== expectedRevision) {
      throw new PlannerError(
        409,
        "Email playbook changed elsewhere. Read the latest rules before deleting.",
      );
    }
    const next = playbook.rules.filter((r) => r.id !== id);
    const removed = next.length !== playbook.rules.length;
    if (removed) {
      playbook.rules = next;
      playbook.revision += 1;
      this.record(state);
    }
    return { revision: playbook.revision, removed };
  }

  muteSender(
    rawSender: string,
    source: MemorySource | null = null,
  ): { revision: number; sender: string; mutedSenders: string[] } {
    const normalized = normalizeSenderPattern(rawSender);
    if (!normalized) {
      throw new PlannerError(400, "Provide a valid email address or @domain to mute.");
    }
    const state = this.load();
    const playbook = this.ensurePlaybook(state);
    const receipt = source
      ? ["email-mute", normalized, source.chat, source.submission].join("/")
      : undefined;
    if (receipt && state.processed.includes(receipt)) {
      return {
        revision: playbook.revision,
        sender: normalized,
        mutedSenders: [...playbook.mutedSenders],
      };
    }
    if (!playbook.mutedSenders.includes(normalized)) {
      if (playbook.mutedSenders.length >= maxMutedSenders) {
        throw new PlannerError(
          409,
          `Muted sender list is full (${maxMutedSenders}). Remove an entry first.`,
        );
      }
      playbook.mutedSenders = [normalized, ...playbook.mutedSenders];
      playbook.revision += 1;
    }
    this.record(state, receipt);
    return {
      revision: playbook.revision,
      sender: normalized,
      mutedSenders: [...playbook.mutedSenders],
    };
  }

  unmuteSender(rawSender: string): { revision: number; removed: boolean; mutedSenders: string[] } {
    const normalized = normalizeSenderPattern(rawSender) ?? rawSender.trim().toLowerCase();
    const state = this.load();
    const playbook = this.ensurePlaybook(state);
    const next = playbook.mutedSenders.filter((s) => s !== normalized);
    const removed = next.length !== playbook.mutedSenders.length;
    if (removed) {
      playbook.mutedSenders = next;
      playbook.revision += 1;
      this.record(state);
    }
    return { revision: playbook.revision, removed, mutedSenders: [...playbook.mutedSenders] };
  }

  /** Record rule hits without bumping edit revision so active Settings forms never spuriously 409. */
  recordEmailRuleHits(ruleIds: readonly string[], atIso = new Date().toISOString()) {
    if (!ruleIds.length) return;
    const state = this.load();
    const playbook = state.emailPlaybook;
    if (!playbook?.rules.length) return;
    const hitSet = new Set(ruleIds);
    let changed = false;
    playbook.rules = playbook.rules.map((rule) => {
      if (!hitSet.has(rule.id)) return rule;
      changed = true;
      return { ...rule, hitCount: (rule.hitCount ?? 0) + 1, lastMatchedAt: atIso };
    });
    if (changed) this.kv.put(key, state);
  }

  handling(event: AgentEventKind): HandlingMemory {
    return this.load().handling?.[event] ?? { event, revision: 0, text: "", source: null };
  }

  instructionsFor(event: AgentEventKind) {
    const state = this.load();
    const topic = eventDefinitions[event].preferenceTopic;
    const preferences = state.preferences.filter(p => p.topic === topic).map(p => p.text);
    const standing = state.handling?.[event]?.text;
    if (!preferences.length) return standing ?? "";
    return [
      "Apply these saved preferences where relevant: " + JSON.stringify(preferences),
      ...(standing ? ["More specific standing instructions: " + standing] : []),
    ].join("\n");
  }

  updateHandling(event: AgentEventKind, change: HandlingChange, source: MemorySource | null = null) {
    agentEventKind.parse(event);
    const { revision, text } = handlingChange.parse(change);
    const state = this.load();
    const prior = state.handling?.[event] ?? {event, revision:0, text:"", source:null};
    const receipt = source && ["handling", event, source.chat, source.submission].join("/");
    if (receipt && state.processed.includes(receipt)) return prior;
    if (prior.revision !== revision)
      throw new PlannerError(409, "These instructions changed. Read the current version before editing.");
    const updated = { event, revision: revision + 1, text, source };
    state.handling = { ...state.handling, [event]: updated };
    this.record(state, receipt ?? undefined);
    return updated;
  }

  settings(automatic: boolean) {
    this.kv.put(key, { ...this.load(), automatic });
    return { automatic };
  }

  add(input: PreferenceInput, source: MemorySource | null = null) {
    const value = preferenceInput.parse(input);
    const state = this.load();
    const receipt = source ? source.chat + "/" + source.submission : undefined;
    if (source?.mode === "automatic" && !state.automatic) return { status: "off" as const };
    if (receipt && state.processed.includes(receipt)) return { status: "handled" as const };
    const duplicate = state.preferences.find((entry) => normalize(entry.text) === normalize(value.text));
    if (duplicate) {
      if (receipt) this.record(state, receipt);
      return { status: "saved" as const, preference: duplicate };
    }
    if (state.preferences.length >= maxPreferences)
      throw new PlannerError(409, "Memory is full. Remove an old preference in Settings → Agents.");
    const preference = { ...value, id: crypto.randomUUID(), updatedAt: new Date().toISOString(), source };
    state.preferences.unshift(preference);
    this.record(state, receipt);
    return { status: "saved" as const, preference };
  }

  private record(state: State, receipt?: string) {
    if (receipt) state.processed = [...state.processed.slice(-255), receipt];
    this.kv.put(key, state);
  }

  edit(id: string, input: PreferenceInput) {
    const value = preferenceInput.parse(input);
    const state = this.load();
    const existing = state.preferences.find((entry) => entry.id === id);
    if (!existing) throw new PlannerError(404, "Preference unavailable.");
    if (state.preferences.some((entry) => entry.id !== id && normalize(entry.text) === normalize(value.text)))
      throw new PlannerError(409, "That preference is already saved.");
    const preference = { ...existing, ...value, source: null, updatedAt: new Date().toISOString() };
    state.preferences = [preference, ...state.preferences.filter((entry) => entry.id !== id)];
    this.record(state);
    return preference;
  }

  remove(id: string) {
    const state = this.load();
    const next = state.preferences.filter((entry) => entry.id !== id);
    const removed = state.preferences.length !== next.length;
    if (removed) this.record({ ...state, preferences: next });
    return { removed };
  }

  recall(topic?: MemoryTopic, query?: string) {
    const candidates = this.load().preferences;
    const terms = words(query ?? "");
    const ranked = candidates.flatMap(({ id, text, topic: entryTopic }) => {
      const overlap = [...words(text)].filter((word) => terms.has(word)).length;
      const matchingTopic = topic === entryTopic;
      if ((topic || terms.size) && !overlap && !matchingTopic) return [];
      return [{ id, text, topic: entryTopic, score: overlap * 2 + Number(matchingTopic) }];
    }).sort((left, right) => right.score - left.score);
    return { preferences: ranked.slice(0, 8).map(({ id, text, topic }) => ({ id, text, topic })),
      more: ranked.length > 8 };
  }
}
