import { z } from "zod";
import {
  CoreInput,
  CoreType,
  type CoreKind,
  type GoalCaptureContext,
} from "../interfaces/core-type.ts";
import type { ClassificationCandidate, CoreClassifier } from "../interfaces/core-classifier.ts";
import type { Task } from "../interfaces/plan.ts";
import { fieldGroupData, type TaskSubtypeDefinition } from "../interfaces/task-plugins.ts";
import type { PluginData } from "../interfaces/plugin-workflows.ts";
import {
  validateGoalConfig,
  type GoalConfig,
  type GoalSubtypeDefinition,
} from "../interfaces/goals.ts";
import type { TitleExtractor, ExtractionField } from "../extractors/clairic.ts";
import { extractSubtasks } from "../extractors/subtasks.ts";
import { extractTaskTime, type TimingContext } from "../extractors/task-time.ts";
import { missingFields } from "../interfaces/plugin-fields.ts";

export async function scoreInput<K extends CoreKind>(
  provider: CoreClassifier,
  id: string,
  input: CoreInput<K>,
  candidates: readonly ClassificationCandidate[],
  signal: AbortSignal,
) {
  if (!candidates.length) return {};
  const results = await provider.classify(
    [
      {
        id,
        kind: input.type(),
        rawInput: input.raw(),
        candidates: candidates.map(({ typeId, instructions }) => ({ typeId, instructions })),
      },
    ],
    signal,
  );
  return results.find((result) => result.id === id)?.scores ?? {};
}

export type SelectedSubtype = {
  definition: TaskSubtypeDefinition<PluginData, unknown>;
  data: PluginData;
  extractFields?: boolean;
};
export async function parsePlannerInput(
  input: CoreInput<Task["kind"]>,
  context: TimingContext & { splitOutline: boolean; skipTiming?: boolean },
  selected: SelectedSubtype[],
  extract?: TitleExtractor,
  signal?: AbortSignal,
) {
  const fields: ExtractionField[] = [];
  const attachments = selected.map(({ definition, data, extractFields = true }) => {
    const paths = (extractFields ? missingFields(definition, data) : []).map((field) => {
      const path = "subtype_" + fields.length;
      fields.push({
        ...field,
        path,
        modelKey: path,
        instructions: definition.label + ". " + field.instructions,
      });
      return { path, destination: field.path };
    });
    return { definition, data: { ...data }, initialData: data, paths };
  });
  const deadline =
    context.deadline || selected.some(({ definition }) => definition.captureTiming === "deadline");
  const [timing, outline] = await Promise.all([
    context.skipTiming
      ? {}
      : extractTaskTime(
          extract,
          input.raw(),
          { ...context, deadline },
          signal && {
            fields,
            signal,
            receive(values) {
              for (const { data, paths } of attachments) {
                for (const { path, destination } of paths) {
                  if (!Object.hasOwn(values, path)) continue;
                  const [key, nested] = destination.split(".");
                  if (nested) data[key] = { ...fieldGroupData(data, key), [nested]: values[path] };
                  else data[key] = values[path];
                }
              }
            },
          },
        ),
    context.splitOutline && context.decisions?.route.outline !== false && input.type() === "task"
      ? extractSubtasks(extract, input.raw(), signal)
      : undefined,
  ]);
  const parsed = attachments.map(({ definition, data, initialData }) => {
    const result = definition.schema.safeParse(data);
    return {
      typeId: definition.id,
      data: result.success ? result.data : definition.schema.parse(initialData),
    };
  });
  return new CoreType(input, { ...timing, ...(outline && { outline }) }, parsed);
}

export async function parseGoalInput(
  input: CoreInput<"goal">,
  context: GoalCaptureContext,
  definition: GoalSubtypeDefinition | undefined,
  extract: TitleExtractor,
  signal: AbortSignal,
) {
  const fields: ExtractionField[] = [];
  if (context.extractTarget)
    fields.push({
      path: "targetDate",
      kind: "date",
      instructions: "Explicit date the user wants to achieve this goal. Omit when absent.",
    });
  if (context.extractCheckIn)
    fields.push({
      path: "nextCheckIn",
      kind: "date",
      instructions: "Explicit date to check in on progress. Omit when absent.",
    });
  for (const field of definition?.fields ?? []) {
    fields.push({
      path: "subtype_" + field.key,
      kind: field.kind === "month" ? "date" : field.kind,
      ...(field.kind === "choice" && { options: field.options }),
      instructions: [
        definition!.label,
        field.label,
        field.kind === "choice" ? "Allowed values: " + field.options.join(", ") : "",
        field.kind === "month" ? "Return the first day of the explicitly identified month." : "",
        "Only extract a value supplied by the user.",
      ]
        .filter(Boolean)
        .join(". "),
    });
  }
  const values = fields.length
    ? await extract(input.raw(), fields, signal, context.referenceDate)
    : {};
  const core: { targetDate?: string; nextCheckIn?: string } = {};
  for (const key of ["targetDate", "nextCheckIn"] as const) {
    if (key === "targetDate" ? !context.extractTarget : !context.extractCheckIn) continue;
    const date = z.iso.date().safeParse(values[key]);
    if (date.success) core[key] = date.data;
  }
  const data: GoalConfig = {};
  if (definition) {
    for (const field of definition.fields) {
      const value = values["subtype_" + field.key];
      if (field.kind === "month" && z.iso.date().safeParse(value).success)
        data[field.key] = String(value).slice(0, 7);
      else if (typeof value === "number" || typeof value === "string") data[field.key] = value;
    }
    try {
      validateGoalConfig(definition, data);
      definition.validate?.(data);
      return new CoreType(input, core, [{ typeId: definition.id, data }]);
    } catch {
      // A goal remains valid on its own when the capture doesn't supply a complete rule.
    }
  }
  return new CoreType(input, core, []);
}
