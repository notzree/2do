import type { Editor } from "@tiptap/core";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { expect, it } from "vite-plus/test";
import {
  captureDraftSelection,
  forgetChatEditor,
  prepareDraftEdit,
  rememberChatEditor,
} from "./agent-editor.ts";
import { editorExtensions } from "./editor-extensions.ts";

function makeEditor(text: string, from: number, to: number) {
  const schema = getSchema(editorExtensions());
  const doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text(text)])]);
  const initial = EditorState.create({
    doc,
    selection: TextSelection.create(doc, from, to),
  });
  let current = initial;
  const dispatched: Transaction[] = [];
  const editor = {
    isDestroyed: false,
    get state() {
      return current;
    },
    view: {
      dom: { isConnected: true },
      dispatch(tr: Transaction) {
        dispatched.push(tr);
        current = current.apply(tr);
      },
    },
  } as unknown as Editor;
  return {
    editor,
    dispatched,
    apply(tr: Transaction) {
      current = current.apply(tr);
    },
  };
}

it("applies reviewed draft edits after selection/blur state transitions and rejects edits when the document changed (M20)", () => {
  const { editor, dispatched, apply } = makeEditor("Hello world", 1, 6);
  rememberChatEditor(editor);
  const draft = captureDraftSelection();
  expect(draft?.text).toBe("Hello");

  const prepared = prepareDraftEdit(draft!, {
    command: "editSelection",
    edit: "replace",
    text: "Hi",
  });
  expect(prepared).toBeTruthy();

  // Simulate clicking the chat/approval button blurring the editor and changing EditorState selection.
  apply(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 11)));
  expect(editor.state).not.toBe(draft!.state);
  expect(editor.state.doc.eq(draft!.state.doc)).toBe(true);

  expect(prepared!.apply()).toBe(true);
  expect(dispatched).toHaveLength(1);
  expect(editor.state.doc.textContent).toBe("Hi world");

  // Once the document itself has diverged from the reviewed snapshot, apply() refuses.
  const stale = prepareDraftEdit(
    { editor, state: draft!.state, text: "Hello" },
    { command: "editSelection", edit: "replace", text: "Nope" },
  );
  expect(stale).toBeUndefined();

  // Prepared edit also refuses if the document changes between prepare() and apply().
  const freshDraft = {
    editor,
    state: editor.state.apply(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 3)),
    ),
    text: "Hi",
  };
  apply(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 3)));
  const preparedAgain = prepareDraftEdit(freshDraft, {
    command: "editSelection",
    edit: "replace",
    text: "Hey",
  });
  expect(preparedAgain).toBeTruthy();
  apply(editor.state.tr.insertText("!", 9));
  expect(preparedAgain!.apply()).toBe(false);
  expect(dispatched).toHaveLength(1);

  forgetChatEditor(editor);
  expect(captureDraftSelection()).toBeUndefined();
});
