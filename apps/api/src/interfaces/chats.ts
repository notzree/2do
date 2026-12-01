import { z } from "zod";

export const chatModel = z.enum({
  "GLM-4.7-Flash": "@cf/zai-org/glm-4.7-flash",
  "Granite 4.0 H Micro": "@cf/ibm-granite/granite-4.0-h-micro",
  "Gemma 4 26B": "@cf/google/gemma-4-26b-a4b-it",
  "GPT-OSS 20B": "@cf/openai/gpt-oss-20b",
  "GPT-OSS 120B": "@cf/openai/gpt-oss-120b",
} as const);
export type ChatModel = z.infer<typeof chatModel>;
export const defaultChatModel = chatModel.enum["GLM-4.7-Flash"];
export const chatModelSettings = z.object({ defaultModel: chatModel, override: chatModel.nullable() });
export type ChatModelSettings = z.infer<typeof chatModelSettings>;
export const chatTurnHeader = /^\[2do turn ([a-f0-9-]{36})(?: ([^\]\s]+))?(?: gmail=([a-f0-9-]{36}))?\]\n/;

export const chatTitle = z.strictObject({ title: z.string().trim().min(1).max(100) });
export const commentAnchor = z.discriminatedUnion("kind", [
  z.strictObject({kind:z.literal("task"), taskId:z.uuid()}),
  z.strictObject({kind:z.literal("proposal"), itemId:z.string().min(1).max(300)}),
]);
export type CommentAnchor = z.infer<typeof commentAnchor>;
export const registerChat = z.union([
  chatTitle.extend({ comment: commentAnchor.optional() }),
  z.strictObject({ openingMessage: z.string().trim().min(1).max(2000) }),
]);
export type RegisterChat = z.infer<typeof registerChat>;
export const commentTarget = z.union([z.uuid(), z.iso.date()]);
export const commentMarkers = z.array(z.object({
  target: commentTarget, title: z.string(), chatId: z.uuid().nullable(), itemId: z.string().nullable(),
}));
export type CommentMarker = z.infer<typeof commentMarkers>[number];
export const sideChat = chatTitle.extend({
  comment: commentAnchor.nullish(),
  titlePending: z.boolean().optional(),
  id: z.uuid(),
  createdAt: z.int().nonnegative(),
  archivedAt: z.int().nullable().optional(),
  lastActivity: z.string().optional(),
  needsAttention: z.int().nonnegative().optional(),
  branch: z
    .object({ messageId: z.string(), excerpt: z.string(), generation: z.string().optional() })
    .nullable()
    .optional(),
});
export const chatList = z.array(sideChat);
export type SideChat = z.infer<typeof sideChat>;
