import { emptyPage, type NotebookDoc } from "@2do/api/notebook";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

// Unplaced carryovers form a prefix in the editor. Keep them out of notebook
// saves until the user arranges blocks across or within that prefix.
const projected = new PluginKey<readonly string[]>("carryoverBlocks");
export const carryoverBlocksPlugin = new Plugin<readonly string[]>({
	key: projected,
	state: {
		init: () => [],
		apply(tr, ids) {
			const replacement = tr.getMeta(projected);
			if (replacement) return replacement;
			if (!tr.docChanged || !ids.length) return ids;
			// A server-confirmed deletion removes a reference without saving the editor again.
			if (tr.getMeta("preventUpdate")) {
				const remaining = new Set(tr.doc.content.content.filter(n => n.type.name === "taskRef").map(n => n.attrs.id));
				return ids.filter(id => remaining.has(id));
			}
			const unchanged = ids.every((id, index) => {
				const node = tr.doc.maybeChild(index);
				return node?.type.name === "taskRef" && node.attrs.id === id;
			});
			return unchanged ? ids : [];
		},
	},
});

export function syncCarryoverBlocks(view: EditorView, ids: readonly string[]) {
	const { state } = view;
	const previous = projected.getState(state)!;
	if (previous.length === ids.length && previous.every((id, i) => id === ids[i])) return;
	const saved = state.doc.content.content.slice(previous.length);
	const placed = new Set(saved.filter(node => node.type.name === "taskRef").map(node => node.attrs.id));
	const next = ids.filter(id => !placed.has(id));
	const blocks = next.map(id => state.schema.nodes.taskRef.create({ id }));
	const tr = state.tr.replaceWith(0, previous.length, blocks);
	view.dispatch(tr.setMeta(projected, next).setMeta("preventUpdate", true).setMeta("addToHistory", false));
}

export function notebookDocument(state: EditorState): NotebookDoc {
	const doc = state.doc.toJSON() as NotebookDoc;
	const count = projected.getState(state)?.length ?? 0;
	if (!count) return doc;
	return count === doc.content.length ? emptyPage().doc : { ...doc, content: doc.content.slice(count) };
}
