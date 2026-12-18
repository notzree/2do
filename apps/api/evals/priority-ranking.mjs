// Run with Node's --experimental-transform-types. Optionally pass the path to
// another checkout's core/priorities.ts to compare exactly the same decisions.
import { strict as assert } from "node:assert";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { prioritize } from "../src/core/priorities.ts";
import { emptyProfile } from "../src/core/priority-preferences.ts";

const timeZone = "America/Toronto",
  day = "2026-12-18";
const now = Date.parse(day + "T10:00:00-05:00");
const time = (m) => new Date(now + m * 60_000).toISOString();
const due = (m) => ({ type: "time", at: time(m), timeZone });
const profile = {
  ...emptyProfile(),
  focus: { day, until: now + 3600_000, area: { id: "tag:gym", label: "#Gym" } },
};
function entry(title, minutes, fields = {}, parents = []) {
  for (const p of parents) p.unlocks++;
  return {
    item: {
      id: title,
      kind: "task",
      title,
      durationMinutes: minutes,
      currentDay: day,
      status: "planned",
      completed: false,
      revision: 1,
      schedule: null,
      ...fields,
    },
    prerequisites: parents.map((p) => p.item),
    unlocks: 0,
    openChildren: 0,
    supports: null,
  };
}

// The oracle only needs addition. A lecture, when present, occupies all
// remaining time from its start to cutoff. A shared prerequisite costs once.
function scenario(shape, work, slack, minutes, urgency) {
  const chain = shape !== "one",
    diamond = shape === "diamond";
  const available = work + (chain ? 5 : 0) + (diamond ? 20 : 0) + slack;
  const deadline = available + (shape === "meeting" ? 60 : 0);
  const research = entry("Research", work);
  const tasks = [research];
  if (chain) {
    if (diamond)
      tasks.push(entry("Part A", 10, {}, [research]), entry("Part B", 10, {}, [research]));
    tasks.push(entry("Submit", 5, { due: due(deadline) }, diamond ? tasks.slice(1) : [research]));
  } else research.item.due = due(deadline);
  if (shape === "meeting")
    tasks.push(
      entry("Lecture", null, {
        kind: "event",
        schedule: { type: "fixed", start: time(available), end: time(deadline) },
      }),
    );
  tasks.push(
    entry("Other", minutes, {
      tags: ["Gym"],
      due: urgency === "none" ? null : due(urgency === "late" ? -5 : 480),
    }),
  );
  return tasks;
}

function evaluate(rank) {
  let cases = 0,
    atRisk = 0,
    misses = 0,
    flexible = 0,
    respected = 0,
    focusMisses = 0;
  for (const shape of ["one", "chain", "meeting", "diamond"])
    for (const work of [10, 25, 45, 90])
      for (const slack of [0, 5, 15, 25, 50])
        for (const minutes of [5, 20, 30, 60, 90])
          for (const urgency of ["late", "today", "none"]) {
            const tasks = scenario(shape, work, slack, minutes, urgency);
            const pick = (options) => rank(tasks, timeZone, now, options).ready[0].title;
            const regular = pick({}),
              focused = pick({ profile });
            cases++;
            if (minutes > slack) {
              atRisk++;
              if (regular !== "Research") misses++;
              if (focused !== "Research") focusMisses++;
            } else if (slack > 15) {
              // Outside the protected 15-minute margin the user's preference
              // should decide a safe choice even against an earlier deadline.
              flexible++;
              if (focused === "Other") respected++;
            }
          }
  return { cases, atRisk, misses, focusMisses, flexible, respected };
}

if (process.argv[2]) {
  const baseline = await import(pathToFileURL(resolve(process.argv[2])).href);
  console.log("Baseline", evaluate(baseline.prioritize));
}
const result = evaluate(prioritize);
console.log("Current", result);
assert.equal(result.misses, 0);
assert.equal(result.focusMisses, 0);
assert.equal(result.respected, result.flexible);
