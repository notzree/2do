// Synthetic inputs only. Replay a full extraction and the gated path against
// the same raw decisions. Never log planner content or credentials.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { ClefClassifier } from "../src/classifiers/clef.ts";
import { clairicExtractor } from "../src/extractors/clairic.ts";
import { CoreInput } from "../src/interfaces/core-type.ts";
import { decideCapture } from "../src/core/capture-decisions.ts";
import { parsePlannerInput } from "../src/core/core-capture.ts";
import { routeCapture, routingPolicy } from "../src/core/model-router.ts";

const run = promisify(execFile);
const examples = [
  ["Buy milk", {}],
  ["Clean out the fridge", {}],
  ["Call the dentist", {}],
  ["Pick up a package from the gym reception desk", {}],
  ["Buy a birthday gift for my teacher", {}],
  ["Study for the ECE 356 midterm", { tags: ["School"] }],
  [
    "Attend my calculus lecture tomorrow at 10 am",
    { tags: ["School"], date: "2026-12-18" },
    "event",
  ],
  ["Leg day at the gym for 45 minutes", { tags: ["Gym"], durationMinutes: 45 }],
  ["Submit my assignment by Friday at 5 pm", { due: "2026-12-18T22:00:00.000Z", tags: ["School"] }],
  ["Read tomorrow for half an hour", { date: "2026-12-18", durationMinutes: 30 }],
  [
    "LeetCode every Monday and Wednesday at 7 pm",
    { repeat: "weekly", weekdays: [1, 3], afterCompletion: false, start: "00:00:00.000Z" },
  ],
  ["Buy gifts for Alice, Bob and Carol", { children: 3 }],
  ["Pack charger, passport and headphones", { children: 3 }],
  [
    "Meet Jordan at 2 pm tomorrow, remind me 15 minutes before",
    { date: "2026-12-18", reminder: 15 },
    "event",
  ],
  ["Water plants #Home", { tags: ["Home"] }],
  ["Plan the summer trip, tag it Travel", { tags: ["Travel"] }],
  ["Call Mom on Sunday", { date: "2026-12-20" }],
  ["Renew passport by January 15, 2027", { due: "2027-01-15" }],
  ["Book a hotel", {}],
  ["Buy gym shoes", {}],
  ["Go to the gym at 6 am tomorrow", { date: "2026-12-18", tags: ["Gym"] }],
  ["Order flowers for the graduation party", {}],
  ["Study for my chemistry exam for 20 minutes", { tags: ["School"], durationMinutes: 20 }],
  ["Remember the password reset process", {}],
];
function grade(fields, truth) {
  const actual = {
    tags: fields.tags ?? [],
    date: fields.schedule?.date ?? fields.schedule?.start?.slice(0, 10),
    due: fields.due?.at ?? fields.due?.date,
    reminder: fields.reminder?.minutes,
    durationMinutes: fields.durationMinutes,
    repeat: fields.recurrence?.frequency,
    children: fields.outline?.children.length,
    afterCompletion: !!fields.recurrence?.afterCompletion,
    weekdays: fields.recurrence?.weekdays,
    start: fields.schedule?.start?.slice(11),
  };
  const expected = { tags: [], ...truth };
  const checks = new Set([...Object.keys(expected), "due", "reminder", "repeat", "children"]);
  if (!truth.repeat) checks.add("date");
  return [...checks].filter((key) => JSON.stringify(actual[key]) !== JSON.stringify(expected[key]));
}

async function trial([text, truth, kind = "task"]) {
  let calls = 0,
    failures = 0;
  const ai = {
    async run(model, body, { signal }) {
      calls++;
      try {
        const { stdout } = await run("cf", ["ai", "run", model, "--body", JSON.stringify(body)], {
          signal,
        });
        return new Response(stdout);
      } catch (error) {
        failures++;
        throw new Error("Workers AI request failed for " + model + " (exit " + error.code + ")");
      }
    },
  };
  const input = new CoreInput(kind, text),
    signal = AbortSignal.timeout(75000);
  const started = Date.now();
  const decision = await decideCapture(
    ClefClassifier.using(ai),
    "test",
    input,
    [],
    ["School", "Gym"],
    signal,
  );
  const decideMs = Date.now() - started;
  const replay = async (route) => {
    const before = calls,
      start = Date.now();
    const parsed = await parsePlannerInput(
      input,
      {
        referenceDate: "2026-12-17",
        timeZone: "America/Toronto",
        splitOutline: true,
        decisions: { ...decision, route },
      },
      [],
      clairicExtractor(ai),
      signal,
    );
    const fields = parsed.coreParsed();
    const errors = grade(fields, truth);
    return { requests: calls - before + 1, ms: Date.now() - start + decideMs, errors, fields };
  };
  const gated = await replay(decision.route);
  const full = await replay({ timing: true, outline: true });
  if (failures) throw new Error("Provider failure during evaluation. Do not score a partial run.");
  const result = { text, kind, decision, gated, full };
  console.log(JSON.stringify(result));
  return result;
}

const results = [];
const repeats = Number(process.env.ROUTER_REPEATS ?? 1);
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 10) throw new Error("Use 1–10 repeats.");
if (process.argv[2] === "--replay") {
  const lines = (await readFile(process.argv[3], "utf8"))
    .split("\n")
    .filter((line) => line.startsWith('{"text":'));
  const rows = lines.map((line) => JSON.parse(line));
  if (
    !rows.length ||
    rows.length % examples.length ||
    examples.some(
      ([input]) =>
        rows.filter((row) => row.text === input).length !== rows.length / examples.length,
    )
  )
    throw new Error("Expected complete synthetic runs.");
  for (const row of rows) {
    const [, truth] = examples.find(([input]) => input === row.text);
    for (const key of ["gated", "full"]) row[key].errors = grade(row[key].fields, truth);
    results.push(row);
  }
} else
  for (let round = 0; round < repeats; round++) {
    for (let i = 0; i < examples.length; i += 2) {
      results.push(...(await Promise.all(examples.slice(i, i + 2).map(trial))));
    }
  }
for (const key of ["full", "gated"]) {
  const rows = results.map((row) => row[key]);
  const times = rows.map((r) => r.ms).sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      key,
      cases: rows.length,
      passed: rows.filter((r) => !r.errors.length).length,
      calls: rows.reduce((n, r) => n + r.requests, 0),
      medianCliMs:
        (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2,
    }),
  );
}
for (const scale of [0.5, 1, 2]) {
  const routes = results.map((r) =>
    routeCapture(r.decision.scores, {
      ...routingPolicy,
      requestPenalty: scale * routingPolicy.requestPenalty,
    }),
  );
  console.log(
    JSON.stringify({
      scale,
      timing: routes.filter((r) => r.timing).length,
      outline: routes.filter((r) => r.outline).length,
    }),
  );
}
// Null comparator for the routing decisions alone. With the same number of
// enabled gates, assign them uniformly at random. Hypergeometric counts give
// the exact distribution and avoid sampling variance. A checklist gate can
// trigger a follow-up call, so equal gates need not cost equal dollars.
function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let total = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++) total = (total * (n - i + 1)) / i;
  return total;
}
for (const gate of ["timing", "outline"]) {
  const rows = results.filter((r) => gate === "timing" || r.kind === "task");
  const needed = ([, truth]) =>
    gate === "timing"
      ? ["repeat", "date", "durationMinutes", "reminder", "due"].some((k) =>
          Object.hasOwn(truth, k),
        )
      : Object.hasOwn(truth, "children");
  const required = rows.filter((r) => needed(examples.find(([text]) => text === r.text)));
  const enabled = rows.filter((r) => r.decision.route[gate]).length;
  const covered = required.filter((r) => r.decision.route[gate]).length;
  const expectedRandomHits = (required.length * enabled) / rows.length;
  const mass = choose(rows.length, enabled);
  let randomAtLeastAsMany = 0;
  for (let n = covered; n <= required.length; n++)
    randomAtLeastAsMany +=
      (choose(required.length, n) * choose(rows.length - required.length, enabled - n)) / mass;
  console.log(
    JSON.stringify({
      gate,
      eligible: rows.length,
      required: required.length,
      enabled,
      covered,
      expectedRandomHits,
      randomAtLeastAsMany,
    }),
  );
}
if (results.some((r) => r.gated.errors.length)) process.exitCode = 1;
