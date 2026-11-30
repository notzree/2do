import * as Y from "yjs";
import { Schema } from "prosemirror-model";
import { initProseMirrorDoc, updateYFragment, yXmlFragmentToProsemirrorJSON } from "y-prosemirror";
import { notebookDoc, type NotebookDoc } from "../interfaces/notebook.ts";
import { PlannerError } from "./planner.ts";

const reference = { group: "block", atom: true, attrs: { id: {} } };
const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    text: { group: "inline" },
    paragraph: { group: "block", content: "text*" },
    heading: { group: "block", content: "text*" },
    taskRef: reference,
    goalRef: reference,
    graphRef: reference,
    image: { group: "block", atom: true, attrs: { id: {}, alt: { default: "" } } },
  },
  marks: { strong: {}, em: {}, underline: {} },
});

export function syncProjection(doc: Y.Doc, page: NotebookDoc) {
  const fragment = doc.getXmlFragment("default");
  const target = schema.nodeFromJSON(page);
  const { meta } = initProseMirrorDoc(fragment, schema);
  doc.transact(() => updateYFragment(doc, fragment, target, meta));
}

export function projection(doc: Y.Doc) {
  const fragment = doc.getXmlFragment("default");
  if (doc.share.size !== 1 || doc.store.pendingStructs || doc.store.pendingDs)
    throw new PlannerError(409, "Incomplete notebook update. Reconnect to sync.");
  // Empty block lists can arise when peers concurrently remove different paragraphs.
  if (!fragment.length) fragment.insert(0, [new Y.XmlElement("paragraph")]);
  const json = yXmlFragmentToProsemirrorJSON(fragment);
  // y-prosemirror supplies attrs: {} on marks with no attributes. Omit that
  // representation detail before the notebook schema checks the entire update.
  for (const block of json.content) {
    for (const run of block.content ?? []) {
      for (const mark of run.marks ?? []) {
        if (
          mark.attrs &&
          typeof mark.attrs === "object" &&
          !Array.isArray(mark.attrs) &&
          !Object.keys(mark.attrs).length
        )
          delete mark.attrs;
      }
    }
  }
  const result = notebookDoc.parse(json);
  schema.nodeFromJSON(result).check();
  return result;
}

export function paragraphs(doc: Y.Doc, page: NotebookDoc) {
  const fragment = doc.getXmlFragment("default");
  return page.content.flatMap((block, index) => {
    if (block.type !== "paragraph" && block.type !== "heading") return [];
    const id = Y.createRelativePositionFromTypeIndex(fragment, index).item!;
    return [
      {
        index,
        anchor: id.client + ":" + id.clock,
        type: block.type,
        text: block.content?.map((t) => t.text).join("") ?? "",
      },
    ];
  });
}
