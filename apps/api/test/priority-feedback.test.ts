import { env } from "cloudflare:test";
import { Temporal } from "@js-temporal/polyfill";
import { expect, it, vi } from "vite-plus/test";
import { priorities, type Priorities, type PriorityTuning } from "../src/interfaces/priorities.ts";

const timeZone = "America/Toronto";
const endpoint = "planning/priorities";
type Snapshot = Priorities & { tuning: PriorityTuning };

function snapshot(value: unknown): Snapshot {
  const result = priorities.parse(value);
  if (!result.tuning) throw new Error("Expected a priority tuning snapshot");
  return { ...result, tuning: result.tuning };
}

function pair({ tuning }: Snapshot) {
  if (!tuning.question) throw new Error("Expected a comparison");
  return { left: tuning.question.left.id, right: tuning.question.right.id };
}

const order = (state: Priorities) => state.ready.map((task) => task.id);
const labels = (state: Priorities) => state.ready.map((task) => task.tags[0]);

async function fixture(thirdArea = false) {
  const stub = env.USER_PLANNER.getByName(crypto.randomUUID());
  const request = (path: string, body?: object) =>
    stub.fetch("https://planner.test/api/" + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  async function json(response: Response) {
    if (!response.ok) throw new Error(response.status + " " + (await response.text()));
    return response.json();
  }
  const read = async (path: string) => json(await request(path));
  const top = endpoint + "?timeZone=America%2FToronto";
  const tuned = async () => snapshot(await read(top + "&tuning=1"));
  const plain = async () => priorities.parse(await read(top));
  const send = (state: Snapshot, action: object) =>
    request(endpoint + "/feedback", {
      timeZone,
      day: state.day,
      revision: state.tuning.revision,
      ...action,
    });
  const change = async (state: Snapshot, action: object) =>
    snapshot(await json(await send(state, action)));
  const create = async (title: string, tag: string) =>
    json(await request("tasks", { title, tags: [tag], backlog: true, durationMinutes: 30 }));
  await create("Algebra exercises", "School");
  await create("Squats", "Gym");
  if (thirdArea) await create("Laundry", "Home");
  return { tuned, plain, send, change, plan: () => read("tasks") };
}

it("learns from a direct choice and serves the same order without exposing tuning to ordinary reads", async () => {
  const f = await fixture();
  const tasks = await f.plan();
  const before = await f.tuned();
  expect(labels(before)).toEqual(["School", "Gym"]);
  expect(before.tuning.learned).toEqual([]);
  const offered = pair(before);
  expect(new Set(Object.values(offered))).toEqual(
    new Set(before.tuning.areas.map((area) => area.id)),
  );
  expect((await f.tuned()).tuning).toEqual(before.tuning);
  const gym = before.tuning.areas.find((area) => area.label.replace(/^#/, "") === "Gym")!;
  const answer = offered.left === gym.id ? "left" : "right";
  const after = await f.change(before, { action: "compare", ...offered, answer });
  expect(after.tuning.revision).toBeGreaterThan(before.tuning.revision);
  expect(after.tuning.question).toBeNull();
  expect(after.tuning.learned).toHaveLength(2);
  expect(after.tuning.learned.find((area) => area.id === gym.id)?.weight).toBeGreaterThan(0);
  expect(after.tuning.learned.find((area) => area.id !== gym.id)?.weight).toBeLessThan(0);
  expect(labels(after)).toEqual(["Gym", "School"]);
  const plain = await f.plain();
  expect(plain).not.toHaveProperty("tuning");
  expect(order(plain)).toEqual(order(after));
  expect((await f.tuned()).tuning).toEqual(after.tuning);
  expect(await f.plan()).toEqual(tasks);
  const other = await fixture();
  expect((await other.tuned()).tuning.learned).toEqual([]);
  expect(labels(await other.plain())).toEqual(labels(before));
  const reset = await f.change(after, { action: "reset" });
  expect(reset.tuning.learned).toEqual([]);
  expect(order(await f.plain())).toEqual(order(before));
});

it.each(["equal", "skip"])(
  "accepts %s once today without introducing a preference",
  async (answer) => {
    const f = await fixture(true);
    const before = await f.tuned();
    const offered = pair(before);
    const third = before.tuning.areas.find((area) => !Object.values(offered).includes(area.id))!;
    const after = await f.change(before, { action: "compare", ...offered, answer });
    expect(after.tuning.question).toBeNull();
    expect((await f.tuned()).tuning.question).toBeNull();
    expect(order(after)).toEqual(order(before));
    expect(after.tuning.learned.every((area) => area.weight === 0)).toBe(true);
    if (answer === "skip") expect(after.tuning.learned).toEqual([]);
    const another = { action: "compare", left: offered.left, right: third.id, answer: "left" };
    expect((await f.send(after, another)).status).toBe(409);
  },
);

it("checks the displayed pair, local day and preference revision before accepting an answer", async () => {
  const f = await fixture(true);
  const before = await f.tuned();
  const compare = { action: "compare", ...pair(before), answer: "left" };
  const yesterday = Temporal.PlainDate.from(before.day).subtract({ days: 1 }).toString();
  const unoffered = before.tuning.areas.find(
    (area) => area.id !== compare.left && area.id !== compare.right,
  )!;
  expect((await f.send(before, { ...compare, day: yesterday })).status).toBe(409);
  expect((await f.send(before, { ...compare, right: unoffered.id })).status).toBe(409);
  expect((await f.send(before, { ...compare, answer: "both" })).status).toBe(400);
  expect((await f.send(before, { ...compare, revision: undefined })).status).toBe(400);
  expect((await f.tuned()).tuning).toEqual(before.tuning);
  const muted = await f.change(before, { action: "mute", muted: true });
  expect(muted.tuning).toMatchObject({ muted: true, question: null, learned: [] });
  const resumed = await f.change(muted, { action: "mute", muted: false });
  expect(pair(resumed)).toEqual(pair(before));
  expect((await f.send(before, compare)).status).toBe(409);
  expect((await f.tuned()).tuning).toEqual(resumed.tuning);
});

it("expires focus at Toronto midnight and avoids repeating yesterday’s comparison", async () => {
  const f = await fixture(true);
  // The clocks have just sprung forward. The civil day ends at 04:00 UTC.
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2030-03-11T03:59:00Z"));
  try {
    const before = await f.tuned();
    expect(before.day).toBe("2030-03-10");
    const offered = pair(before);
    const trained = await f.change(before, { action: "compare", ...offered, answer: "right" });
    const focused = await f.change(trained, { action: "focus", id: offered.left });
    expect(focused.tuning.focus?.id).toBe(offered.left);
    expect(focused.tuning.learned).toEqual(trained.tuning.learned);
    expect(focused.ready[0].tags).toContain(before.tuning.question!.left.label.replace(/^#/, ""));
    expect(order(await f.plain())).toEqual(order(focused));
    now.mockReturnValue(Date.parse("2030-03-11T04:01:00Z"));
    const tomorrow = await f.tuned();
    expect(tomorrow.day).toBe("2030-03-11");
    expect(tomorrow.tuning.focus).toBeNull();
    expect(order(tomorrow)).toEqual(order(trained));
    expect(new Set(Object.values(pair(tomorrow)))).not.toEqual(new Set(Object.values(offered)));
  } finally {
    now.mockRestore();
  }
});
