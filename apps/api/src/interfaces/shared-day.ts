import { z } from "zod";

export const paragraphEdit = z.strictObject({
  anchor: z.string().regex(/^\d+:\d+$/),
  expectedText: z.string().max(64_000),
  text: z.string().max(64_000),
});
export const sharedParagraph = z.object({
  anchor: paragraphEdit.shape.anchor,
  type: z.enum(["paragraph", "heading"]),
  text: z.string(),
});
export type ParagraphEdit = z.infer<typeof paragraphEdit>;

export const maxSharedBytes = 1024 * 1024;
export const frame = { vector: 0, update: 1, awareness: 2, ack: 3, references: 4 } as const;
export function packet(kind: number, bytes = new Uint8Array() as Uint8Array) {
  const value = new Uint8Array(1 + bytes.length);
  value[0] = kind;
  value.set(bytes, 1);
  return value.buffer;
}
