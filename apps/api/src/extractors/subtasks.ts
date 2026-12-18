import { WorkersAiError } from "../workers-ai.ts";
import type { ExtractionField, TitleExtractor } from "./clairic.ts";

import type { TaskOutline } from "../interfaces/core-type.ts";
export type { TaskOutline } from "../interfaces/core-type.ts";

const headingFields: ExtractionField[] = [
  {
    path: "parent",
    modelKey: "parent_task",
    kind: "text",
    instructions: "Shared task heading, verbatim. Include the verb and its shared object, such as Buy gifts. Exclude names or items to check off.",
  },
  {
    path: "body",
    modelKey: "checklist_body",
    kind: "text",
    instructions:
      "The exact span containing the items to do or subjects to work on. Start at the first item, after the shared action and any introductory words such as subtask. End at the last item. Return null unless there are multiple separately completable items.",
  },
];
const itemFields: ExtractionField[] = [
  {
    path: "children",
    modelKey: "items",
    kind: "text-list",
    instructions:
      "Copy each separate item or person in the checklist verbatim and in order. Preserve numeric labels and multiword items. For buy gifts for Mom, Dad and Bob return Mom, Dad, Bob.",
  },
];

export async function extractSubtasks(
  extract: TitleExtractor | undefined,
  text: string,
  parentSignal?: AbortSignal,
): Promise<TaskOutline | undefined> {
  if (!extract) return;
  const timeout = AbortSignal.timeout(15_000);
  const signal = parentSignal ? AbortSignal.any([timeout, parentSignal]) : timeout;
  try {
    const { parent, body } = await extract(text, headingFields, signal);
    if (typeof parent !== "string" || typeof body !== "string") return;
    const title = parent.trim();
    if (
      !title ||
      title.length > 240 ||
      !text.includes(title) ||
      !body.trim() ||
      !text.includes(body)
    )
      return;
    const result = await extract(text, itemFields, signal);
    if (!Array.isArray(result.children)) return;
    const children = result.children.map((item) => item.trim());
    if (children.length < 2 || children.length > 100 || new Set(children).size !== children.length)
      return;
    let offset = 0;
    for (const child of children) {
      const start = body.indexOf(child, offset);
      if (!child || child.length > 240 || child === title || start < 0) return;
      offset = start + child.length;
    }
    return { title, children };
  } catch (error) {
    if (parentSignal && error instanceof WorkersAiError && error.dailyQuotaExceeded) throw error;
    console.warn(JSON.stringify({ event: "subtask_extraction_unavailable" }));
  }
}
