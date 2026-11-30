import { defineTool } from "@flue/runtime";
import { array, maxLength, minLength, object, optional, picklist, pipe, string, uuid } from "valibot";
import type { UserPlanner } from "../user-planner.ts";
import { memoryTopic } from "../interfaces/agent-memory.ts";
import { publicChat } from "./chat-identity.ts";

const topics = picklist(memoryTopic.options);
const explicitSave = /^(?:(?:please|can you|could you)\s+)?(?:remember|save (?:this|my) preference)\b[\s,:]*(?:that\s+)?/i;
const explicitDelete = /^(?:(?:please|can you|could you)\s+)?(?:forget|remove (?:this|my|the) preference)\b/i;
const standingPreference = /^(?:i (?:prefer|usually|typically|always|like|work best|focus best)\b|my (?:preferred|usual)\b)/i;
const temporary = /\b(?:today|tomorrow|tonight|this (?:week|month|weekend|morning|afternoon|evening)|just this once|for now|for this task)\b/i;

export function preferenceFromMessage(request: string) {
  const prefix = explicitSave.exec(request);
  const text = (prefix ? request.slice(prefix[0].length) : request).split(/(?<=[.!?])\s+|\n/)[0].trim();
  if (!text || text.length > 240 || temporary.test(text)) return;
  if (prefix) return { text, mode: "explicit" as const };
  if (standingPreference.test(text)) return { text, mode: "automatic" as const };
}

export function recallPreferences(planner: DurableObjectStub<UserPlanner>, allowed: boolean) {
  return defineTool({
    name: "recallPreferences",
    description: "Find relevant saved preferences across chats or look up a preference to forget. Omit filters only when asked what is remembered.",
    input: object({ topic: optional(topics), query: optional(pipe(string(), maxLength(160))) }),
    async run({ data }) {
      if (!allowed) throw new Error("Memory lookup requires a current user message.");
      return JSON.stringify(await planner.recallAgentPreferences(data.topic, data.query));
    },
  });
}

export function rememberPreference(
  planner: DurableObjectStub<UserPlanner>,
  conversation: string,
  submission: string | undefined,
  candidate: ReturnType<typeof preferenceFromMessage>,
) {
  return defineTool({
    name: "rememberPreference",
    description: "Save the directly stated preference from this message. Choose its topic. The application retains the original user wording.",
    input: object({ topic: topics }),
    async run({ data }) {
      if (!submission || !candidate)
        throw new Error("Saving memory requires an eligible preference in the current user message.");
      return JSON.stringify(await planner.saveAgentPreference(
        { topic: data.topic, text: candidate.text },
        { chat: publicChat(conversation), submission, mode: candidate.mode },
      ));
    },
  });
}

export function mayForgetPreference(request: string) {
  return explicitDelete.test(request);
}

export function forgetPreference(planner: DurableObjectStub<UserPlanner>, allowed: boolean) {
  return defineTool({
    name: "forgetPreference",
    description: "Forget saved preferences by their exact IDs after the user explicitly asks to forget them. Find the IDs using recallPreferences.",
    input: object({ ids: pipe(array(pipe(string(), uuid())), minLength(1), maxLength(8)) }),
    async run({ data }) {
      if (!allowed) throw new Error("Forgetting memory requires an explicit request in the current user message.");
      return JSON.stringify(await planner.forgetAgentPreferences(data.ids));
    },
  });
}
