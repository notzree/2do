// Exercise the production classifier and extractor against synthetic captures only.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { supportsKind } from "../src/interfaces/task-plugins.ts";
import { ClefClassifier } from "../src/classifiers/clef.ts";
import { clairicExtractor } from "../src/extractors/clairic.ts";
import { CoreInput } from "../src/interfaces/core-type.ts";
import { selectSubtype } from "../src/interfaces/core-classifier.ts";
import { parseGoalInput, parsePlannerInput, scoreInput } from "../src/core/core-capture.ts";
import { productivityPlugin } from "../src/plugins/productivity.ts";
import { fitnessPlugin } from "../src/plugins/fitness.ts";
import { FitnessCatalog } from "../src/core/fitness-catalog.ts";
import { nutritionPlugin } from "../src/plugins/meal.ts";

const exec = promisify(execFile);
const ai = {
  async run(model, payload, { signal }) {
    const { stdout } = await exec("cf", ["ai", "run", model, "--body", JSON.stringify(payload)], {
      signal,
    });
    return new Response(stdout);
  },
};
const classifier = ClefClassifier.using(ai);
const extract = Object.assign(clairicExtractor(ai), {
  planningIntents: classifier.planningIntents.bind(classifier),
});
const plugins = [
  productivityPlugin,
  nutritionPlugin,
  fitnessPlugin(new FitnessCatalog({ activities: () => [] })),
];
const cases = [
  ["task", "Run 5 km tomorrow at 7 am", "fitness.activity"],
  ["task", "Dinner with salmon and rice tomorrow at 7 pm", "nutrition.meal"],
  ["event", "Proposal submissions close Friday at 5 pm", "productivity.deadline"],
  ["event", "Team sync tomorrow at 2 pm on https://meet.example.com/team. Agenda: hiring and onboarding.", "productivity.meeting"],
  ["goal", "Complete 4 focused work sessions every week", "productivity.weekly-work"],
];
for (const [kind, raw, expected] of cases) {
  const input = new CoreInput(kind, raw);
  const types = plugins.flatMap((p) =>
    kind === "goal"
      ? (p.goalSubtypes ?? [])
      : p.subtypes.filter((t) => supportsKind(t.appliesTo, kind)),
  );
  const specs = types.map((t) => ({ typeId: t.id, instructions: t.classification.instructions }));
  const signal = AbortSignal.timeout(60000);
  const scores = await scoreInput(classifier, "synthetic", input, specs, signal);
  const winner = selectSubtype(
    specs.map((s) => s.typeId),
    scores,
  );
  assert.equal(winner, expected);
  const type = types.find((t) => t.id === winner);
  const context = { referenceDate: "2026-12-02", timeZone: "America/Toronto" };
  const parsed =
    kind === "goal"
      ? await parseGoalInput(
          input,
          { ...context, extractTarget: true, extractCheckIn: true },
          type,
          extract,
          signal,
        )
      : await parsePlannerInput(
          input,
          { ...context, splitOutline: true },
          [{ definition: type, data: { ...type.initialData, ...type.fromTitle?.(raw) } }],
          extract,
          signal,
        );
  const core = parsed.coreParsed();
  const [attachment] = parsed.subtypes();
  console.log(JSON.stringify({ kind, winner, fields: core, data: attachment?.data }));
  assert.equal(attachment?.typeId, expected);
  if (kind === "goal") assert.equal(attachment.data.count, 4);
  if (expected === "productivity.deadline") {
    assert.equal(core.due?.at, "2026-12-04T22:00:00.000Z");
    assert.equal(core.schedule, undefined);
  }
  if (expected === "productivity.meeting") {
    assert.equal(core.schedule?.start, "2026-12-03T19:00:00.000Z");
    assert.equal(core.meeting?.joinUrl, "https://meet.example.com/team");
    assert.deepEqual(attachment.data.agenda, ["hiring", "onboarding"]);
  }
  if (expected === "fitness.activity") {
    assert.equal(core.schedule?.start, "2026-12-03T12:00:00.000Z");
    assert.equal(attachment.data.distanceKm, 5);
  }
  if (expected === "nutrition.meal") {
    assert.equal(core.schedule?.start, "2026-12-04T00:00:00.000Z");
    assert.deepEqual(attachment.data.foods, ["salmon", "rice"]);
  }
}
