import { expect, it } from "vite-plus/test";
import { prioritize } from "../src/core/priorities.ts";
import { availability, dayContext, deadlinePressure } from "../src/core/priority-time.ts";
import { applyFeedback, emptyProfile, preferencesFor } from "../src/core/priority-preferences.ts";
import type { PriorityInput } from "../src/db/priorities.ts";
import { task, type Task } from "../src/interfaces/plan.ts";

const zone = "America/Toronto",
  day = "2026-12-18";
const now = Date.parse(day + "T10:00:00-05:00");
const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const due = (inMinutes: number) => ({ type: "time" as const, at: at(inMinutes), timeZone: zone });
const fixed = (from: number, to: number) => ({
  type: "fixed" as const,
  start: at(from),
  end: at(to),
});
function entry(
  title: string,
  durationMinutes: number | null,
  fields: Partial<Task> = {},
  parents: PriorityInput[] = [],
): PriorityInput {
  return {
    item: task.parse({
      id: crypto.randomUUID(),
      kind: "task",
      title,
      durationMinutes,
      schedule: null,
      status: "planned",
      parentId: null,
      revision: 1,
      completed: false,
      ...fields,
    }),
    prerequisites: parents.map((p) => p.item),
    supports: null,
    openChildren: 0,
  };
}
const meeting = (from: number, to: number, title = "Class") =>
  entry(title, null, { kind: "event", schedule: fixed(from, to) });
const focus = (tag: string) => ({
  ...emptyProfile(),
  focus: {
    area: { id: "tag:" + tag.toLowerCase(), label: "#" + tag },
    day,
    until: now + 3_600_000,
  },
});
const order = (inputs: PriorityInput[], profile = emptyProfile()) =>
  prioritize(inputs, zone, now, { profile, tuning: true }).ready.map((x) => x.title);

it("finds the last safe opening for a lab chain even when another goal is today's focus", () => {
  const review = entry("Review SQL plans", 20);
  const submit = entry("Submit lab", 5, { due: due(90) }, [review]);
  const report = entry("Write report", 90, { due: due(420), tags: ["Writing"] });
  const items = [
    report,
    submit,
    meeting(25, 90),
    review,
    entry("Old errand", 10, { due: due(-60) }),
  ];
  const options = { profile: focus("Writing"), tuning: true };
  const result = prioritize(items, zone, now, options);
  expect(result.ready[0]).toMatchObject({
    title: "Review SQL plans",
    reason: expect.stringContaining("Submit lab"),
  });
  expect(result.tuning?.question).toBeNull();
  expect(result.blocked).toEqual([
    { id: submit.item.id, title: "Submit lab", blocker: "Review SQL plans" },
  ]);
  expect(result.ready.find((r) => r.title === "Write report")?.reason).toContain("longer opening");
  const later = prioritize(items, zone, now + 300_000, options);
  expect(later.ready[0].reason).toContain("5 min short");
  expect(later.ready[0].reason).not.toContain("Fits");
  review.item.status = "completed";
  review.item.completed = true;
  expect(prioritize(items, zone, now + 20 * 60000, options).ready[0].title).toBe("Submit lab");
});

it("protects a deadline from an otherwise preferred distraction only when starting it would consume the remaining slack", () => {
  const homework = entry("Homework", 45, { due: due(70) });
  const run = entry("Go for a run", 26, { tags: ["Fitness"] });
  expect(order([homework, run], focus("Fitness"))).toEqual(["Homework", "Go for a run"]);
  run.item.durationMinutes = 25;
  expect(order([homework, run], focus("Fitness"))).toEqual(["Go for a run", "Homework"]);
});

it("charges parallel prerequisites, shared work and overlapping calendar blocks just once", () => {
  const shared = entry("Read brief", 5);
  const first = entry("Part A", 15, {}, [shared]);
  const second = entry("Part B", 10, {}, [shared]);
  const final = entry("Send", 5, { due: due(65) }, [first, second]);
  const inputs = [shared, first, second, final, meeting(10, 30), meeting(20, 40)];
  const ctx = dayContext(zone, now);
  const time = availability(inputs, ctx);
  expect(time.capacity(now + 65 * 60_000)).toBe(35);
  const p = deadlinePressure(inputs, ctx, time);
  expect(p.pressure.get(shared.item.id)).toMatchObject({ slack: 0, target: { title: "Send" } });
  expect(order(inputs)).toEqual(["Read brief"]);
  expect(prioritize(inputs, zone, now).ready[0].reason).toContain("Send");
});

it("passes a parent's deadline to its actionable child without billing the container twice", () => {
  const parent = entry("Capstone", 90, { due: due(20) });
  parent.openChildren = 1;
  const child = entry("Finish slides", 20, { parentId: parent.item.id });
  const result = prioritize([parent, child, entry("Inbox", 5)], zone, now);
  expect(result.ready[0].title).toBe("Finish slides");
  expect(result.ready[0].reason).toContain("Capstone");
  expect(result.ready[0].reason).not.toContain("short");
  expect(result.ready.map((x) => x.id)).not.toContain(parent.item.id);
});

it("respects accepted sessions while excluding future work and treating a window as flexible", () => {
  const current = entry("Read now", 30, { workSessions: [{ ...fixed(-5, 25), pinned: true }] });
  const later = entry("Tomorrow", 20, { currentDay: "2026-12-19" });
  const planned = entry("Class prep", 30, { schedule: fixed(30, 60) });
  const window = entry("Errands", 30, { schedule: { ...fixed(-5, 200), type: "window" } });
  const important = entry("Revision", 10, { due: due(15) });
  expect(order([window, important, current, planned, later])).toEqual([
    "Read now",
    "Revision",
    "Errands",
  ]);
});

it("marks overlapping events as busy until the combined end, ignoring calendars marked free", () => {
  const free = meeting(-10, 90, "FYI");
  free.item.meeting = { busy: false };
  const inputs = [
    free,
    meeting(-20, 10),
    meeting(5, 30),
    meeting(40, 90),
    entry("Brief", 10, { tags: ["Work"] }),
    entry("Lift", 30, { tags: ["Gym"] }),
  ];
  const result = prioritize(inputs, zone, now, { tuning: true });
  expect(result.availableAt).toBe(at(30));
  expect(result.nextChange).toBe(Date.parse(at(5)));
  expect(result.ready[0]).toMatchObject({
    title: "Brief",
    reason: expect.stringContaining("Fits"),
  });
  expect(result.tuning?.question).toBeNull();
});

it("recommends starting longer work now if waiting through the next commitment leaves too little time", () => {
  const study = entry("Study", 55, { due: due(100) });
  const result = prioritize([meeting(20, 60), entry("Cleanup", 10), study], zone, now);
  expect(result.ready[0]).toMatchObject({
    title: "Study",
    reason: expect.stringContaining("Start before Class"),
  });
  expect(result.ready[0].reason).not.toContain("Fits");
});

it("does not invent minutes or treat a cancelled prerequisite as a reason to reserve the day", () => {
  const cancelled = entry("Cancelled", 20, { status: "cancelled" });
  const blocked = entry("Stuck", 60, { due: due(60) }, [cancelled]);
  const unknown = entry("Call", null);
  const study = entry("Study", 20, { tags: ["School"] });
  const result = prioritize([cancelled, blocked, unknown, study, meeting(25, 90)], zone, now, {
    profile: focus("School"),
  });
  expect(result.blocked[0].blocker).toBe("Cancelled");
  expect(result.ready.map((r) => r.title)).toEqual(["Study", "Call"]);
  expect(result.ready[1]).toMatchObject({
    minutes: null,
    reason: expect.stringContaining("unknown"),
  });
});

it("credits only tasks made ready by the last remaining prerequisite", () => {
  const a = entry("Alpha", 15),
    b = entry("Beta", 15);
  const next = entry("Waiting", 10, {}, [a, b]);
  const more = [entry("One", 10, {}, [b]), entry("Two", 10, {}, [b])];
  const result = prioritize([a, b, next, ...more], zone, now);
  expect(result.ready[0]).toMatchObject({ title: "Beta", reason: "Opens 2 tasks" });
  expect(result.ready[1].reason).not.toContain("Opens");
});

it("uses duration history conservatively for fit, leaving the planned duration and habit alone", () => {
  const habit = entry("Gym", 20, {
    seriesId: crypto.randomUUID(),
    schedule: { type: "day", date: day },
  });
  habit.history = { minutes: 45, samples: 4 };
  const inputs = [habit, meeting(25, 60), entry("Prepare lunch", 20)];
  const result = prioritize(inputs, zone, now);
  expect(result.ready[0].title).toBe("Prepare lunch");
  expect(result.ready[1]).toMatchObject({
    minutes: 45,
    reason: expect.stringContaining("4 logged sessions"),
  });
  expect(habit.item.durationMinutes).toBe(20);
  habit.item.durationMinutes = 60;
  expect(prioritize(inputs, zone, now).ready[1].minutes).toBe(60);
});

it("asks only about distinct actionable choices and gradually returns stale ratings toward neutral", () => {
  const first = entry("Accounting", 10, { tags: ["School"] });
  const second = entry("Databases", 10, { tags: ["ＳＣＨＯＯＬ"] });
  const inferred = entry("Gym", 10, { tags: ["Fitness"], inferredTags: true });
  expect(
    prioritize([first, second, inferred], zone, now, { tuning: true }).tuning?.question,
  ).toBeNull();
  const gym = entry("Lift", 10, { tags: ["Fitness"] });
  const tuning = prioritize([first, gym], zone, now, { tuning: true }).tuning!;
  const { left, right } = tuning.question!;
  const learned = applyFeedback(
    emptyProfile(),
    {
      action: "compare",
      left: left.id,
      right: right.id,
      answer: "left",
      timeZone: zone,
      day,
      revision: 0,
    },
    tuning,
    day,
    dayContext(zone, now).midnight,
    now,
  );
  const weight = preferencesFor(learned, day, now).ratings.get(left.id)!;
  expect(weight).toBeGreaterThan(0);
  expect(preferencesFor(learned, day, now + 60 * 86400000).ratings.get(left.id)).toBeCloseTo(
    weight / 2,
  );
  expect(
    prioritize([first, gym], zone, now + 86400000, { tuning: true, profile: learned }).tuning
      ?.question,
  ).toBeNull();
});

it("transfers a goal preference through a chain without relabeling the actions", () => {
  const step = entry("Find lecturer's notes", 20);
  const draft = entry("Draft answers", 25, {}, [step]);
  const final = entry("Submit assignment", 5, {}, [draft]);
  const course = { id: "goal:" + crypto.randomUUID(), label: "Finish database course" };
  final.goals = [course];
  final.supports = course.label;
  const other = entry("Study algorithms", 20, { tags: ["Interviews"] });
  const profile = { ...emptyProfile(), focus: { area: course, day, until: now + 60000 } };
  const result = prioritize([other, final, draft, step], zone, now, { profile, tuning: true });
  expect(result.tuning?.areas).toContainEqual(course);
  expect(result.ready[0]).toMatchObject({
    title: step.item.title,
    tags: [],
    goal: null,
    reason: expect.stringContaining("Submit assignment"),
  });
  expect(step.item.tags).toBeUndefined();
});

it.each([30, 40, 60])(
  "a lost deadline does not consume the remaining opening for work due in %i minutes",
  (deadline) => {
    const late = entry("Already impossible", 90, { due: due(30), tags: ["Gym"] });
    const viable = entry("Can still submit", 30, { due: due(deadline) });
    for (const items of [
      [late, viable],
      [viable, late],
    ]) {
      const result = prioritize(items, zone, now, { profile: focus("Gym") });
      expect(result.ready[0].title).toBe("Can still submit");
      expect(result.ready[0].reason).not.toContain("short");
      expect(result.ready[1].reason).toContain("60 min short");
    }
  },
);

it("offers the booked work that begins when the current meeting ends", () => {
  const study = entry("Study", 30, { workSessions: [{ ...fixed(20, 50), pinned: true }] });
  const result = prioritize([entry("Other", 60), study, meeting(-10, 20)], zone, now);
  expect(result.availableAt).toBe(at(20));
  expect(result.ready[0]).toMatchObject({ title: "Study", reason: "Scheduled after your event" });
});

it("keeps the same recommendation when a task's equally opposed tags change order", () => {
  const profile = {
    ...emptyProfile(),
    ratings: [
      { id: "tag:gym", label: "#Gym", weight: 0.6, answers: 1, updated: now },
      { id: "tag:school", label: "#School", weight: -0.6, answers: 1, updated: now },
    ],
  };
  const mixed = entry("Mixed", 20, { tags: ["Gym", "School"] });
  const other = entry("Admin", 20);
  const before = order([mixed, other], profile);
  mixed.item.tags?.reverse();
  expect(order([mixed, other], profile)).toEqual(before);
});

it("counts the unscheduled remainder separately from a protected future session", () => {
  const study = entry("Study", 70, {
    due: due(75),
    workSessions: [{ ...fixed(10, 30), pinned: true }],
  });
  const cleanup = entry("Cleanup", 10);
  const result = prioritize([cleanup, study], zone, now);
  expect(result.ready[0]).toMatchObject({
    title: "Study",
    minutes: 50,
    reason: expect.stringContaining("50 min still unbooked"),
  });
  study.item.durationMinutes = 20;
  expect(order([study, cleanup])).toEqual(["Cleanup"]);
});

it("checks commitments across midnight and preserves a habit session that is still live", () => {
  const late = Date.parse("2026-12-19T04:45:00Z");
  const run = entry("Long run", 60);
  const note = entry("Write down ideas", 10);
  const afterMidnight = meeting(845, 900);
  expect(prioritize([afterMidnight, run, note], zone, late).ready[0].title).toBe(
    "Write down ideas",
  );
  const nightShift = entry("Night shift", 60, {
    schedule: fixed(825, 885),
    seriesId: crypto.randomUUID(),
    currentDay: day,
  });
  expect(prioritize([nightShift, note], zone, late + 30 * 60000).ready[0].title).toBe(
    "Night shift",
  );
});

it("suggests a real later opening and skips gaps that are too short", () => {
  const report = entry("Write", 90);
  const result = prioritize([meeting(25, 90), meeting(120, 180), report], zone, now);
  expect(result.ready[0].reason).toMatch(/Opening at 1:00\s?PM/);
  expect(report.item.schedule).toBeNull();
});
