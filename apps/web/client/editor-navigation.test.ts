import { stepNotebookSurface } from "./notebook-focus.ts";
import { expect, it, vi } from "vite-plus/test";
import { getSchema } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection, type Plugin } from "@tiptap/pm/state";
import type { Node } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { editorExtensions } from "./editor-extensions.ts";
import {
	bindNotebookEditorEvents,
	NotebookVim,
	normalSelection,
} from "./editor-navigation.ts";
import { deleteCurrentBlock, deleteEmptyLine, moveLine, removeDeletedTask, stepLine } from "./editor-keys.ts";
import { carryoverBlocksPlugin, notebookDocument, syncCarryoverBlocks } from "./carryover-blocks.ts";

function mockView(doc: Node, cursor: number, plugins: Plugin[] = []) {
	let state = EditorState.create({ doc, selection: TextSelection.create(doc, cursor), plugins });
	const dom = new EventTarget();
	const focus = vi.fn();
	const view = {
		dom,
		get state() {
			return state;
		},
		focus,
		dispatch(transaction: Parameters<EditorView["dispatch"]>[0]) {
			state = state.apply(transaction);
		},
	} as unknown as EditorView;
	return { view, dom, focus };
}

const schema = getSchema(editorExtensions());

it("saves carried blocks in notebook order only after they are arranged", () => {
	const ids = [crypto.randomUUID(), crypto.randomUUID()];
	const note = schema.node("paragraph", null, schema.text("Plan"));
	const { view } = mockView(schema.node("doc", null, [note]), 5, [carryoverBlocksPlugin]);
	syncCarryoverBlocks(view, ids);
	view.dispatch(view.state.tr.insertText("!"));
	const edited = schema.node("paragraph", null, schema.text("Plan!"));
	expect(notebookDocument(view.state).content).toEqual([edited.toJSON()]);

	view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)));
	moveLine(view, 1);
	const saved = notebookDocument(view.state);
	expect(saved.content).toEqual([
		{ type: "taskRef", attrs: { id: ids[0] } }, edited.toJSON(), { type: "taskRef", attrs: { id: ids[1] } },
	]);
	const { view: reopened } = mockView(schema.nodeFromJSON(saved), 2, [carryoverBlocksPlugin]);
	syncCarryoverBlocks(reopened, ids);
	expect(notebookDocument(reopened.state)).toEqual(saved);
});

it("refreshes unplaced carryovers without adding them to a draft or leaving stale blocks", () => {
	const ids = [crypto.randomUUID(), crypto.randomUUID()];
	const note = schema.node("paragraph");
	const { view } = mockView(schema.node("doc", null, [note]), 1, [carryoverBlocksPlugin]);
	syncCarryoverBlocks(view, ids);
	removeDeletedTask(view, ids[0]);
	expect(notebookDocument(view.state).content).toEqual([note.toJSON()]);
	syncCarryoverBlocks(view, []);
	expect(view.state.doc.content.content).toEqual([note]);
});

it("enters Insert from the notebook shell at the selected day's existing caret", () => {
	const doc = schema.node("doc", null, [schema.node("paragraph", null, schema.text("note"))]);
	const { view, dom, focus } = mockView(doc, 3);
	const setMode = vi.fn();
	const unbind = bindNotebookEditorEvents(view, setMode);
	dom.dispatchEvent(new Event("notebook-insert"));
	expect(focus).toHaveBeenCalledOnce();
	expect(setMode).toHaveBeenCalledExactlyOnceWith("Insert");
	expect(view.state.selection.from).toBe(3);
	expect(view.state.doc).toBe(doc);
	unbind();
});

it.each([-1, 1] as const)("removes a blank edge line in direction %s, preserving the adjacent heading", (direction) => {
	const blank = schema.node("paragraph");
	const heading = schema.node("heading", null, schema.text("Title"));
	const leading = direction === -1;
	const doc = schema.node("doc", null, leading ? [blank, heading] : [heading, blank]);
	const { view } = mockView(doc, leading ? 1 : heading.nodeSize + 1);
	expect(deleteEmptyLine(view, direction)).toBe(true);
	expect(view.state.doc.content.content).toEqual([heading]);
	expect(view.state.selection.$head.parentOffset).toBe(leading ? 0 : heading.content.size);
});

it.each([-1, 1] as const)("deletes only the blank line between task references in direction %s", (direction) => {
	const first = schema.node("taskRef", { id: crypto.randomUUID() });
	const last = schema.node("taskRef", { id: crypto.randomUUID() });
	const doc = schema.node("doc", null, [first, schema.node("paragraph"), last]);
	const { view } = mockView(doc, first.nodeSize + 1);
	expect(deleteEmptyLine(view, direction)).toBe(true);
	expect(view.state.doc.content.content).toEqual([first, last]);
	expect((view.state.selection as NodeSelection).node).toBe(direction === -1 ? first : last);
});

it("leaves ordinary text, range deletions and the day's sole empty line to the editor", () => {
	const blank = schema.node("paragraph");
	const note = schema.node("paragraph", null, schema.text("note"));
	const doc = schema.node("doc", null, [blank, note]);
	const { view } = mockView(doc, blank.nodeSize + 1);
	expect(deleteEmptyLine(view, -1)).toBe(false);
	view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 1, blank.nodeSize + 2)));
	expect(deleteEmptyLine(view, 1)).toBe(false);
	expect(view.state.doc).toBe(doc);
	const only = mockView(schema.node("doc", null, blank), 1);
	expect(deleteEmptyLine(only.view, -1)).toBe(false);
	expect(deleteEmptyLine(only.view, 1)).toBe(false);
});

it("enters the adjacent day's editor in Normal mode at its first or last line", () => {
	const doc = schema.nodeFromJSON({
		type: "doc",
		content: [
			{ type: "paragraph", content: [{ type: "text", text: "first day" }] },
			{ type: "paragraph", content: [{ type: "text", text: "next day" }] },
		],
	});
	const { view, dom, focus } = mockView(doc, 2);
	const modes: string[] = [];
	const unbind = bindNotebookEditorEvents(view, (mode) => modes.push(mode));

	dom.dispatchEvent(new CustomEvent("notebook-enter", { detail: 1 }));
	expect(focus).toHaveBeenCalledTimes(1);
	expect(modes).toEqual(["Normal"]);
	expect(view.state.selection.from).toBe(1);

	dom.dispatchEvent(new CustomEvent("notebook-enter", { detail: -1 }));
	expect(focus).toHaveBeenCalledTimes(2);
	expect(modes).toEqual(["Normal", "Normal"]);
	expect(view.state.selection.from).toBe(doc.content.size - doc.lastChild!.nodeSize + 1);

	dom.dispatchEvent(new Event("notebook-write"));
	expect(modes.at(-1)).toBe("Insert");
	expect(view.state.doc.childCount).toBe(3);
	expect(view.state.selection.from).toBe(view.state.doc.content.size - 1);
	dom.dispatchEvent(new Event("notebook-write"));
	expect(view.state.doc.childCount).toBe(3);

	unbind();
});

it("enters Normal in the blank capture line and selects adjacent task references in both directions", () => {
	const first = schema.node("taskRef", { id: crypto.randomUUID() });
	const second = schema.node("taskRef", { id: crypto.randomUUID() });
	const doc = schema.node("doc", null, [first, second, schema.node("paragraph")]);
	const { view } = mockView(doc, doc.content.size - 1);
	const caret = normalSelection(view.state.selection);
	expect(caret.$head.parent.type.name).toBe("paragraph");
	view.dispatch(view.state.tr.setSelection(caret));
	for (const [direction, expected] of [
		[-1, second],
		[-1, first],
		[1, second],
	] as const) {
		expect(stepLine(view, direction)).toBe(true);
		const selection = view.state.selection;
		expect(selection).toBeInstanceOf(NodeSelection);
		expect((selection as NodeSelection).node.attrs.id).toBe(expected.attrs.id);
		expect(normalSelection(selection)).toBe(selection);
	}
	expect(stepLine(view, 1)).toBe(true);
	expect(view.state.selection.eq(caret)).toBe(true);
});

it("backs up one character inside a text block and leaves its first position valid", () => {
	const doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text("note")])]);
	expect(normalSelection(TextSelection.create(doc, 4)).from).toBe(3);
	expect(normalSelection(TextSelection.create(doc, 1)).from).toBe(1);
});

it("crosses editor boundaries in both directions without re-entering embedded subtasks", () => {
	const stop = (editor: boolean, parentEditor: object | null = null) => ({
		parentElement: { closest: (selector: string) => selector === ".ProseMirror" ? parentEditor : null },
		getClientRects: () => [{ height: 20 }],
		matches: () => editor,
		focus: vi.fn(),
		scrollIntoView: vi.fn(),
		dispatchEvent: vi.fn(),
		closest: () => ({ querySelectorAll: () => stops }),
	});
	const before = stop(true);
	const child = stop(false, before);
	const scheduled = stop(false);
	const after = stop(true);
	const stops = [before, child, scheduled, after];
	const step = (current: ReturnType<typeof stop>, dir: 1 | -1) =>
		stepNotebookSurface(current as unknown as HTMLElement, dir);
	expect(step(after, -1)).toBe(true);
	expect(scheduled.focus).toHaveBeenCalledOnce();
	expect(step(scheduled, -1)).toBe(true);
	expect(before.dispatchEvent).toHaveBeenCalledWith(
		expect.objectContaining({ type: "notebook-enter", detail: -1 }),
	);
	expect(step(before, -1)).toBe(false);
	expect(step(before, 1)).toBe(true);
	expect(scheduled.focus).toHaveBeenCalledTimes(2);
	expect(step(scheduled, 1)).toBe(true);
	expect(after.dispatchEvent).toHaveBeenCalledWith(
		expect.objectContaining({ type: "notebook-enter", detail: 1 }),
	);
	expect(step(after, 1)).toBe(false);
	expect(child.focus).not.toHaveBeenCalled();
});

it("dd on a task requests a planner deletion. Its receipt removes only references to that ID", () => {
	const id = crypto.randomUUID();
	const ref = schema.node("taskRef", { id });
	const other = schema.node("taskRef", { id: crypto.randomUUID() });
	const note = schema.node("paragraph", null, [schema.text("Keep writing")]);
	const doc = schema.node("doc", null, [ref, ref, schema.node("graphRef", { id }), other, note]);
	const { view } = mockView(doc, doc.content.size - 1);
	view.dispatch(view.state.tr.setSelection(NodeSelection.create(doc, 0)));
	const tr = view.state.tr;
	const remove = vi.fn();
	const extension = NotebookVim.configure({ deleteTask: remove });
	expect(deleteCurrentBlock(tr, extension.options.deleteTask)).toBe(true);
	expect(remove).toHaveBeenCalledExactlyOnceWith(id);
	expect(tr.docChanged).toBe(false);
	removeDeletedTask(view, id);
	expect(view.state.doc.content.content).toEqual([other, note]);
	expect((view.state.selection as NodeSelection).node).toBe(other);
});

it("keeps dd on a graph a local block edit and preserves a text caret when task links disappear", () => {
	const id = crypto.randomUUID();
	const ref = schema.node("taskRef", { id });
	const graph = schema.node("graphRef", { id });
	const note = schema.node("paragraph", null, [schema.text("Keep writing")]);
	const doc = schema.node("doc", null, [graph, ref, note]);
	const { view } = mockView(doc, doc.content.size - 2);
	const remove = vi.fn();
	const tr = view.state.tr.setSelection(NodeSelection.create(doc, 0));
	expect(deleteCurrentBlock(tr, remove)).toBe(true);
	expect(remove).not.toHaveBeenCalled();
	expect(tr.doc.content.content).toEqual([ref, note]);
	const offset = view.state.selection.$from.parentOffset;
	removeDeletedTask(view, id);
	expect(view.state.selection.$from.parent).toBe(note);
	expect(view.state.selection.$from.parentOffset).toBe(offset);
});
