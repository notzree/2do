import { preferenceInput, type AgentPreference, type MemorySource, type MemoryTopic, type PreferenceInput } from "../interfaces/agent-memory.ts";
import { PlannerError } from "./planner-error.ts";

const key = "copilot:memory";
const maxPreferences = 80;
type State = { automatic: boolean; preferences: AgentPreference[]; processed: string[] };
const normalize = (text: string) => text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const words = (text: string) => new Set(normalize(text).match(/[\p{L}\p{N}]{3,}/gu) ?? []);

export class AgentMemory {
  constructor(private readonly kv: DurableObjectStorage["kv"]) {}

  private load(): State {
    return this.kv.get<State>(key) ?? { automatic: false, preferences: [], processed: [] };
  }

  read() {
    const { automatic, preferences } = this.load();
    return { automatic, preferences };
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
