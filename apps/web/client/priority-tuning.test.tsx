import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { DailyPriorities } from "./daily-priorities.tsx";
import { PriorityTuningDialog } from "./priority-tuning.tsx";
import {
  applyPrioritySnapshot,
  feedbackFor,
  latestPriorities,
  priorityFeedbackMutation,
  priorityQuery,
  priorityTime,
  usePriorityFeedback,
  type Priorities,
  type Tuning,
} from "./priority-tuning-query.ts";
import { api, PlannerRequestError } from "./query.ts";

const timeZone = "America/Toronto";
const left = { id: "area:school", label: "#School" };
const right = { id: "goal:1", label: "Run a 5K" };
const tuning: Tuning = {
  revision: 9,
  muted: false,
  focus: null,
  areas: [left, right],
  question: { left, right },
  learned: [],
};
const snapshot: Priorities = {
  day: "2031-11-01",
  nextChange: Date.parse("2031-11-02T04:00:00Z"),
  ready: [
    { id: crypto.randomUUID(), title: "Prepare slides", revision: 6, reason: "Due today",
      tags: ["School"], goal: null, minutes: 20 },
    { id: crypto.randomUUID(), title: "Short jog", revision: 7, reason: "Supports a goal",
      tags: [], goal: right.label, minutes: 15 },
  ],
  commitment: null, blocked: [], mail: [], tuning,
};
const ranked: Priorities = {
  ...snapshot, ready: snapshot.ready.toReversed(),
  tuning: {
    ...tuning, revision: 10, question: null,
    learned: [{ ...right, weight: 0.6, answers: 1 }, { ...left, weight: -0.6, answers: 1 }],
  },
};
const response = (data: Priorities) => ({ data, response: new Response() });
const noop = () => {};

afterEach(() => vi.restoreAllMocks());

function overview(data: Priorities) {
  const client = new QueryClient();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  client.setQueryData(priorityQuery(zone).queryKey, data);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <DailyPriorities inspect={noop} update={async () => true} busy={false} openDay={noop} />
    </QueryClientProvider>,
  );
}

it("keeps recommendations first and presents a compact, optional question only when supplied", () => {
  const html = overview(snapshot);
  expect(html).toContain('aria-label="Tune priorities"');
  expect(html).toContain("Plan with AI");
  expect(html.indexOf("Prepare slides")).toBeLessThan(html.indexOf("Which usually matters more"));
  for (const label of ["#School", "Run a 5K", "Equal", "Skip", "future suggestions"])
    expect(html).toContain(label);
  expect(html).not.toContain("##School");
  expect(html).not.toContain("<dialog");
  expect(overview(ranked)).not.toContain("Which usually matters more");
  expect(overview({ ...snapshot, tuning: { ...tuning, muted: true } })).not.toContain("Which usually matters more");
  expect(overview({ ...snapshot, tuning: undefined })).not.toContain("Tune priorities");
  expect(overview({ ...ranked, tuning: { ...ranked.tuning!, focus: left } })).toContain("Clear today’s focus");
});

it("shows relative preferences and retained focus even when its area is no longer a candidate", () => {
  function Panel() {
    const feedback = usePriorityFeedback(timeZone);
    return <PriorityTuningDialog
      tuning={{ ...ranked.tuning!, areas: [left], focus: right, muted: true }}
      feedback={feedback} send={noop} close={noop} />;
  }
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}><Panel /></QueryClientProvider>,
  );
  expect(html).toContain("Today’s focus");
  expect(html).toContain("Clear focus");
  expect(html).toContain("Resume");
  expect(html).toContain('value="goal:1" selected=""');
  expect(html).toContain("Higher");
  expect(html).toContain("Lower");
  expect(html).toContain("1 answer");
  expect(html).not.toContain("0.6");
  expect(html).not.toContain("60%");
  expect(html).not.toContain('role="alertdialog"');
});

it("uses the snapshot day and the planner's local zone at midnight and across years", () => {
  const at = "2031-11-02T02:00:00Z"; // Still November 1 in Toronto.
  const clock = new Date(at).toLocaleTimeString(undefined, {
    hour: "numeric", minute: "2-digit", timeZone,
  });
  expect(priorityTime(at, snapshot.day, timeZone)).toEqual(clock);
  const overnight = priorityTime("2031-11-02T07:30:00Z", snapshot.day, timeZone);
  expect(overnight).toContain(new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone })
    .format(new Date("2031-11-02T07:30:00Z")));
  expect(priorityTime("2032-01-01T08:30:00Z", "2031-12-31", timeZone)).toContain("2032");
  const html = overview({ ...snapshot, availableAt: at });
  expect(html).toContain("Up next after");
  expect(html).toContain('dateTime="' + at + '"');
});

it("only compares the displayed pair and keeps temporary focus and control requests separate", () => {
  const guards = { timeZone, day: snapshot.day, revision: 9 };
  for (const answer of ["left", "right", "equal", "skip"] as const) {
    expect(feedbackFor(snapshot, timeZone, { action: "compare", answer })).toEqual({
      ...guards, action: "compare", left: left.id, right: right.id, answer,
    });
  }
  for (const action of [
    { action: "focus", id: left.id }, { action: "focus", id: null }, { action: "mute", muted: true },
    { action: "mute", muted: false }, { action: "reset" },
  ] as const) expect(feedbackFor(snapshot, timeZone, action)).toEqual({ ...guards, ...action });
  expect(feedbackFor(ranked, timeZone, { action: "compare", answer: "left" })).toBeNull();
  expect(feedbackFor({ ...snapshot, tuning: undefined }, timeZone, { action: "reset" })).toBeNull();
});

it("uses one tuned read, replaces the ranking directly after feedback and never replays a successful POST", async () => {
  const client = new QueryClient();
  const query = priorityQuery(timeZone);
  const read = vi.spyOn(api, "GET").mockResolvedValue(response(snapshot));
  const write = vi.spyOn(api, "POST").mockResolvedValue(response(ranked));
  const data = await client.fetchQuery(query);
  expect(read).toHaveBeenCalledWith("/api/planning/priorities", expect.objectContaining({
    params: { query: { timeZone, tuning: "1" } },
  }));
  expect(write).not.toHaveBeenCalled();
  const body = feedbackFor(data, timeZone, { action: "compare", answer: "right" })!;
  await client.getMutationCache().build(client, priorityFeedbackMutation(client, timeZone)).execute(body);
  expect(write).toHaveBeenCalledOnce();
  expect(write).toHaveBeenCalledWith("/api/planning/priorities/feedback", { body });
  expect(read).toHaveBeenCalledOnce();
  expect(client.getQueryData(query.queryKey)).toEqual(ranked);
  client.clear();
});

it("cancels stale polling even if transport ignores abort, while accepting clock-only changes and a new day", async () => {
  const client = new QueryClient();
  const query = priorityQuery(timeZone);
  client.setQueryData(query.queryKey, snapshot);
  const delayed = Promise.withResolvers<Priorities>();
  let signal: AbortSignal | undefined;
  const poll = client.fetchQuery({
    queryKey: query.queryKey,
    queryFn: context => {
      signal = context.signal;
      return delayed.promise;
    },
  }).catch(() => null);
  await applyPrioritySnapshot(client, timeZone, ranked);
  expect(signal?.aborted).toBe(true);
  delayed.resolve(snapshot);
  await poll;
  expect(client.getQueryData(query.queryKey)).toEqual(ranked);
  expect(latestPriorities(ranked, snapshot)).toBe(ranked);
  const changed = { ...ranked, ready: [] };
  expect(latestPriorities(ranked, changed)).toBe(changed);
  const tomorrow = { ...snapshot, day: "2031-11-02" };
  expect(latestPriorities(ranked, tomorrow)).toBe(tomorrow);
  expect(latestPriorities(tomorrow, ranked)).toBe(tomorrow);
  client.clear();
});

it("refreshes the live snapshot on a 409 without submitting a stale answer against a different pair", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const query = priorityQuery(timeZone);
  client.setQueryData(query.queryKey, snapshot);
  const read = vi.spyOn(api, "GET").mockResolvedValue(response(ranked));
  const write = vi.spyOn(api, "POST").mockRejectedValue(new PlannerRequestError(409, "Changed"));
  const unsubscribe = new QueryObserver(client, query).subscribe(noop);
  try {
    const body = feedbackFor(snapshot, timeZone, { action: "compare", answer: "left" })!;
    const run = client.getMutationCache().build(client, priorityFeedbackMutation(client, timeZone));
    await expect(run.execute(body)).rejects.toMatchObject({ status: 409 });
    expect(write).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledOnce();
    expect(client.getQueryData(query.queryKey)).toEqual(ranked);
  } finally {
    unsubscribe();
    client.clear();
  }
});
