// Run with node --experimental-transform-types apps/api/evals/habits.mjs.
// Fixed synthetic inputs only. The production preview does not write any tasks.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { ClefClassifier } from "../src/classifiers/clef.ts";
import { clairicExtractor } from "../src/extractors/clairic.ts";
import { previewHabit } from "../src/core/habits.ts";
import { firstHabitDay, habitPreview } from "../src/interfaces/habits.ts";

const run = promisify(execFile);
const cwd = fileURLToPath(new URL("..", import.meta.url));
const examples = [
  [
    "LeetCode every Monday and Wednesday at 7 pm",
    {
      title: "LeetCode",
      first: "2026-12-21",
      frequency: "weekly",
      weekdays: [1, 3],
      clock: "19:00",
    },
  ],
  [
    "Gym every Monday, Wednesday and Friday at 6 pm for 45 minutes, remind me 15 minutes before #Training",
    {
      title: "Gym",
      first: "2026-12-18",
      frequency: "weekly",
      weekdays: [1, 3, 5],
      clock: "18:00",
      duration: 45,
      reminder: 15,
      tags: ["Training"],
    },
  ],
  [
    "Read every weekday for 20 minutes",
    {
      title: "Read",
      first: "2026-12-17",
      frequency: "weekly",
      weekdays: [1, 2, 3, 4, 5],
      duration: 20,
    },
  ],
  [
    "Practice piano every other Saturday at 9 am",
    {
      title: "Practice piano",
      first: "2026-12-19",
      frequency: "weekly",
      weekdays: [6],
      interval: 2,
      clock: "09:00",
    },
  ],
  [
    "Review flashcards daily at 8 am",
    { title: "Review flashcards", first: "2026-12-17", frequency: "daily", clock: "08:00" },
  ],
  [
    "Go for a walk every weekend",
    { title: "Go for a walk", first: "2026-12-19", frequency: "weekly", weekdays: [6, 7] },
  ],
  ["Book a gym tour tomorrow", { source: "choose" }],
  ["Water plants every 3 days after I finish", { source: "unsupported" }],
  [
    "Gym every Tuesday and Thursday at 6 pm",
    { title: "Gym", first: "2026-12-17", frequency: "weekly", weekdays: [2, 4], clock: "18:00" },
  ],
];
async function trial([text, expected]) {
  let requests = 0;
  let providerError;
  const answers = {};
  const ai = {
    async run(model, input, { signal }) {
      requests++;
      try {
        const { stdout } = await run("cf", ["ai", "run", model, "--body", JSON.stringify(input)], {
          cwd,
          signal,
        });
        if (input.fields)
          for (const [field, answer] of Object.entries(JSON.parse(stdout).answers))
            if (answer.value != null) answers[field] = answer.value;
        return new Response(stdout);
      } catch (error) {
        const status =
          error.stderr?.match(/\[code: \d+\]|\b[45]\d\d\b/i)?.[0] ?? error.code ?? error.name;
        providerError = new Error(
          "Cloudflare CLI failed running " +
            model +
            " (" +
            status +
            "). Check API access before retrying.",
        );
        throw error;
      }
    },
  };
  const classifier = ClefClassifier.using(ai);
  const extractor = Object.assign(clairicExtractor(ai), {
    planningIntents: classifier.planningIntents.bind(classifier),
  });
  const start = Date.now();
  const preview = habitPreview.parse(
    await previewHabit(
      {
        text,
        date: "2026-12-17",
        timeZone: "America/Toronto",
      },
      extractor,
    ),
  );
  const { draft, source } = preview;
  if (providerError) throw providerError;
  const actual = {
    source,
    title: draft.title,
    first: firstHabitDay(draft.start, draft.recurrence),
    frequency: draft.recurrence.frequency,
    interval: draft.recurrence.interval,
    weekdays: draft.recurrence.weekdays,
    clock: draft.clock,
    duration: draft.durationMinutes,
    reminder: draft.reminder?.minutes,
    tags: draft.tags,
  };
  const errors = Object.entries({
    source: "detected",
    interval: 1,
    weekdays: undefined,
    clock: undefined,
    reminder: undefined,
    tags: undefined,
    ...expected,
  })
    .filter(([key, value]) => !isDeepStrictEqual(actual[key], value))
    .map(([key]) => key);
  console.log(
    JSON.stringify({
      text,
      actual,
      errors,
      requests,
      cliMs: Date.now() - start,
      ...(errors.length && { answers }),
    }),
  );
  return !errors.length;
}
const requested = process.argv.slice(2).map(Number);
const chosen = examples.filter(
  (_, index) => requested.length === 0 || requested.includes(index + 1),
);
if (!chosen.length)
  throw new Error("Pass one-based scenario numbers or omit them to run all scenarios.");
let passed = 0;
for (const example of chosen) if (await trial(example)) passed++;
console.log(JSON.stringify({ passed, total: chosen.length }));
if (passed !== chosen.length) process.exitCode = 1;
