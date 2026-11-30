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
export const agentMemoryState = memorySettings.extend({ preferences: z.array(agentPreference) });
export type PreferenceInput = z.infer<typeof preferenceInput>;
export type AgentPreference = z.infer<typeof agentPreference>;
export type MemorySource = z.infer<typeof memorySource>;
export type MemoryTopic = z.infer<typeof memoryTopic>;
