import { agentEventKind, handlingChange } from "./agent-events.ts";
import { emailCategory } from "./connectors.ts";
import { z } from "zod";

export const memoryTopic = z.enum(["schedule", "work", "communication", "general"]);
export const preferenceInput = z.strictObject({
  topic: memoryTopic,
  text: z.string().trim().min(1).max(240),
});
export const memorySource = z.object({
  chat: z.union([z.literal("me"), z.uuid()]),
  submission: z.uuid(),
  mode: z.enum(["explicit", "automatic"]),
});
export const agentPreference = preferenceInput.extend({
  id: z.uuid(),
  updatedAt: z.iso.datetime(),
  source: memorySource.nullable(),
});
export const memorySettings = z.strictObject({ automatic: z.boolean() });
export const handlingMemory = handlingChange.extend({
  event: agentEventKind,
  source: memorySource.nullable(),
});
export type HandlingMemory = z.infer<typeof handlingMemory>;

export const emailRuleMatch = z
  .strictObject({
    senders: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
    labels: z.array(z.string().min(1).max(128)).max(20).optional(),
    categories: z.array(emailCategory).max(5).optional(),
    subjectContains: z.array(z.string().trim().min(1).max(120)).max(10).optional(),
    semanticCondition: z.string().trim().min(1).max(300).optional(),
  })
  .refine(
    (m) =>
      Boolean(
        m.senders?.length ||
          m.labels?.length ||
          m.categories?.length ||
          m.subjectContains?.length ||
          m.semanticCondition,
      ),
    "Provide at least one match condition.",
  );
export type EmailRuleMatch = z.infer<typeof emailRuleMatch>;

export const emailRuleAction = z.enum([
  "quiet",
  "digest",
  "notify_now",
  "react",
  "draft_reply",
  "propose_send",
  "ask",
]);
export type EmailRuleAction = z.infer<typeof emailRuleAction>;

export const emailPlaybookRule = z.strictObject({
  id: z.uuid(),
  label: z.string().trim().min(1).max(120),
  enabled: z.boolean().default(true),
  priority: z.int().min(0).max(100).default(50),
  match: emailRuleMatch,
  action: emailRuleAction,
  instruction: z.string().trim().max(1000).default(""),
  hitCount: z.int().nonnegative().default(0),
  lastMatchedAt: z.iso.datetime().nullable().default(null),
  source: memorySource.nullable(),
  updatedAt: z.iso.datetime(),
});
export type EmailPlaybookRule = z.infer<typeof emailPlaybookRule>;

export const emailPlaybookRuleInput = z.strictObject({
  id: z.uuid().optional(),
  label: z.string().trim().min(1).max(120),
  enabled: z.boolean().optional(),
  priority: z.int().min(0).max(100).optional(),
  match: emailRuleMatch,
  action: emailRuleAction,
  instruction: z.string().trim().max(1000).optional(),
  expectedRevision: z.int().nonnegative().optional(),
});
export type EmailPlaybookRuleInput = z.infer<typeof emailPlaybookRuleInput>;

export const mutedSenderInput = z.strictObject({
  sender: z.string().trim().min(1).max(200),
});
export type MutedSenderInput = z.infer<typeof mutedSenderInput>;

export const suggestedMute = z.strictObject({
  sender: z.string(),
  dismissals: z.int().positive(),
});
export type SuggestedMute = z.infer<typeof suggestedMute>;

export const emailPlaybookState = z.strictObject({
  revision: z.int().nonnegative(),
  rules: z.array(emailPlaybookRule),
  mutedSenders: z.array(z.string()),
  suggestedMutes: z.array(suggestedMute).default([]),
});
export type EmailPlaybookState = z.infer<typeof emailPlaybookState>;

export const agentMemoryState = memorySettings.extend({
  preferences: z.array(agentPreference),
  handling: z.array(handlingMemory),
  emailPlaybook: emailPlaybookState,
});
export type PreferenceInput = z.infer<typeof preferenceInput>;
export type AgentPreference = z.infer<typeof agentPreference>;
export type MemorySource = z.infer<typeof memorySource>;
export type MemoryTopic = z.infer<typeof memoryTopic>;

const bracketedAddress = /<([^<>\s@]+@[^<>\s@]+)>/;
const bareAddress = /([^\s<>,"'@]+@[^\s<>,"'@]+\.[^\s<>,"'@]+)/;
const domainPattern = /^@?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)$/i;

/** Normalize a sender email ("Name <a@b.com>" -> "a@b.com") or domain ("@b.com" / "b.com" -> "@b.com"). */
export function normalizeSenderPattern(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  const bracket = bracketedAddress.exec(trimmed)?.[1];
  if (bracket) return bracket;
  const bare = bareAddress.exec(trimmed)?.[1];
  if (bare) return bare;
  const dom = domainPattern.exec(trimmed)?.[1];
  if (dom) return "@" + dom;
  return null;
}

/** Extract the normalized lowercase email address from a raw RFC From header. */
export function extractSenderEmail(fromHeader?: string): string | null {
  if (!fromHeader) return null;
  const trimmed = fromHeader.trim().toLowerCase();
  const bracket = bracketedAddress.exec(trimmed)?.[1];
  if (bracket) return bracket;
  const bare = bareAddress.exec(trimmed)?.[1];
  return bare ?? null;
}

/** Match a sender header against exact email or @domain patterns. */
export function matchesSenderPattern(
  fromHeader: string | undefined,
  patterns: readonly string[],
): boolean {
  if (!patterns.length || !fromHeader) return false;
  const addr = extractSenderEmail(fromHeader);
  if (!addr) return false;
  const atIndex = addr.lastIndexOf("@");
  const domain = atIndex >= 0 ? addr.slice(atIndex) : "";
  for (const raw of patterns) {
    const p = normalizeSenderPattern(raw);
    if (!p) continue;
    if (p.startsWith("@")) {
      if (domain === p || (domain.length > p.length && domain.endsWith("." + p.slice(1))))
        return true;
    } else if (addr === p) {
      return true;
    }
  }
  return false;
}
