import { expect, it } from "vite-plus/test";
import { getSchema } from "@tiptap/core";
import { notebookDoc } from "@2do/api/notebook";
import { editorExtensions } from "./editor-extensions.ts";

it("round-trips saved notebook content through the Tiptap schema", () => {
	const saved = notebookDoc.parse({
		type: "doc",
		content: [
			{ type: "paragraph", content: [{ type: "text", text: "Plan", marks: [{ type: "strong" }] }] },
			{ type: "heading", content: [{ type: "text", text: "Notes" }] },
			{ type: "taskRef", attrs: { id: crypto.randomUUID() } },
			{ type: "graphRef", attrs: { id: crypto.randomUUID() } },
			{ type: "image", attrs: { id: "a".repeat(64), alt: "sketch" } },
		],
	});
	const schema = getSchema(editorExtensions());

	expect(notebookDoc.parse(schema.nodeFromJSON(saved).toJSON())).toEqual(saved);
});

it("rejects invalid pasted image asset IDs and reference UUIDs and clamps image alt text (H14)", () => {
	const schema = getSchema(editorExtensions());
	const imageParse = schema.nodes.image.spec.parseDOM![0].getAttrs!;
	const taskRefParse = schema.nodes.taskRef.spec.parseDOM![0].getAttrs!;

	const mockEl = (dataset: Record<string, string>, alt?: string) =>
		({ dataset, alt, getAttribute: () => null }) as unknown as HTMLElement;

	expect(imageParse(mockEl({ asset: "../tasks" }, "bad"))).toBe(false);
	expect(imageParse(mockEl({ asset: "A".repeat(64) }, "upper"))).toBe(false);
	const validAsset = "a".repeat(64);
	expect(imageParse(mockEl({ asset: validAsset }, "x".repeat(300)))).toEqual({
		id: validAsset,
		alt: "x".repeat(240),
	});

	expect(taskRefParse(mockEl({ id: "not-a-uuid" }))).toBe(false);
	const validId = crypto.randomUUID();
	expect(taskRefParse(mockEl({ id: validId }))).toEqual({ id: validId });

	const rendered = schema.nodes.image.spec.toDOM!(
		schema.nodes.image.create({ id: "a/b", alt: "pic" }),
	) as [string, Record<string, string>];
	expect(rendered[1].src).toBe("/api/images/a%2Fb");
});
