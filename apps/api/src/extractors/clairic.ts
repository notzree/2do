import { z } from "zod";
import { runJsonModel, type PlannerAiBinding } from "../workers-ai.ts";

export type ExtractionField = {
  path: string;
  modelKey?: string;
  optionalAnswer?:boolean;
  kind: "number" | "text-list" | "text" | "choice" | "date" | "time" | "duration" | "boolean";
  options?: readonly string[];
  ground?: string;
  instructions: string;
};
export type PlanningIntent = "repeat"|"alert"|"backlog"|"meeting"|"study"|"deadline"|"dependency"|"tags";
export type TitleExtractor = ((
  title: string,
  fields: ExtractionField[],
  signal: AbortSignal,
  referenceDate?: string,
) => Promise<Record<string, number | string | string[] | boolean>>) & {planningIntents?:(title:string,signal:AbortSignal)=>Promise<PlanningIntent[]>};

const answer = z.object({
  value: z.unknown(),
  valid: z.boolean().optional(),
  complete: z.boolean().optional(),
});
const output = z.object({
  answers: z.record(z.string(), answer),
  truncated: z.boolean().optional(),
});

export function clairicExtractor(ai: PlannerAiBinding): TitleExtractor {
  return async (title, fields, signal, referenceDate) => {
    const specs = Object.fromEntries(
      fields.map(({ kind, instructions, modelKey }, i) => [
        modelKey ?? "f" + i,
        kind === "text-list"
          ? { type: "list", items: "text", instructions }
          : { type: kind === "choice" ? "text" : kind, instructions },
      ]),
    );
    const result = output.parse(
      await runJsonModel(
        ai,
        "@cf/cloudflare/clairic",
        {
          model: "clairic",
          state: title,
          fields: specs,
          ...(referenceDate && { reference_date: referenceDate }),
        },
        signal,
      ),
    );
    if (result.truncated && !fields.every(f=>f.optionalAnswer)) throw new Error("Incomplete title extraction");
    const values: Awaited<ReturnType<TitleExtractor>> = {};
    for (const [i, field] of fields.entries()) {
      const item = result.answers[field.modelKey ?? "f" + i];
      if (!item || item.valid === false || item.complete === false){
        if(field.optionalAnswer)continue;
        throw new Error("Invalid title extraction");
      }
      if(field.optionalAnswer && item.value!=null){
        const expected=field.kind==="date"||field.kind==="time"||field.kind==="choice"||field.kind==="text"?"string":field.kind==="duration"?"number":field.kind;
        if(expected==="text-list"?!Array.isArray(item.value)||item.value.some(s=>typeof s!=="string"):typeof item.value!==expected)continue;
      }
      if (item.value == null) continue;
      const ground = field.ground ?? title;
      if (field.kind === "number" || field.kind === "duration")
        values[field.path] = z.number().parse(item.value);
      else if (field.kind === "date" || field.kind === "time")
        values[field.path] = z.string().parse(item.value);
      else if (field.kind === "boolean") values[field.path] = z.boolean().parse(item.value);
      else if (field.kind === "text") {
        if (typeof item.value === "string" && item.value.trim() && ground.includes(item.value))
          values[field.path] = item.value;
      } else if (field.kind === "choice") {
        if (typeof item.value === "string") {
          const choice = item.value.trim();
          const matched = field.options
            ? field.options.find((option) => option === choice) ??
              field.options.find((option) => option.toLowerCase() === choice.toLowerCase())
            : choice || undefined;
          if (matched) values[field.path] = matched;
        }
      } else {
        const items = z
          .array(z.string())
          .parse(item.value)
          .map((text) => text.trim())
          .filter((text) => text.length > 0 && ground.includes(text));
        if (items.length) values[field.path] = items;
      }
    }
    return values;
  };
}
