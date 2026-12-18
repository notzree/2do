import type { PriorityInput, PriorityStore } from "../db/priorities.ts";
import { tagKey } from "../interfaces/plan.ts";
import type { Priorities, PriorityArea, PriorityFeedback } from "../interfaces/priorities.ts";
import { PlannerError } from "./planner-error.ts";
import {
  applyFeedback,
  emptyProfile,
  preferencesFor,
  preferenceScale,
  tuningFor,
  type Comparable,
  type Preferences,
  type PriorityProfile,
} from "./priority-preferences.ts";
import {
  availability,
  dayContext,
  deadlinePressure,
  estimate,
  waitingOn,
  type DayContext,
  type Pressure,
} from "./priority-time.ts";

type Ranked = Comparable & { row: Priorities["ready"][number]; deadline: number };
type Calendar = ReturnType<typeof availability>;
const band = {
  scheduled: 0,
  lastOpening: 1,
  atRisk: 2,
  flexible: 3,
  later: 4,
  displacesDeadline: 5,
} as const;
type Options = { profile?: PriorityProfile; tuning?: boolean };

function areasOf({ item, goals = [] }: PriorityInput) {
  return [
    ...goals,
    ...(item.tags ?? []).map((label) => ({ id: "tag:" + tagKey(label), label: "#" + label })),
  ];
}

type Benefit = { area: PriorityArea; via: string };
function explicitAreas(input: PriorityInput) {
  return input.item.inferredTags ? (input.goals ?? []) : areasOf(input);
}

// A goal attached to "Submit lab" should also guide the order of its untagged
// prerequisites. Keep the actual tags and goal links untouched. Propagate the
// strongest four distinct benefits along each edge at most once per benefit.
function downstreamBenefits(graph: ReturnType<typeof deadlinePressure>, prefs: Preferences) {
  const { index, parents, stranded } = graph;
  const benefits = new Map<string, Benefit[]>();
  const sources: { item: PriorityInput["item"]; area: PriorityArea; value: number }[] = [];
  for (const id of parents.keys()) {
    const input = index.get(id);
    if (!input || stranded.has(id)) continue;
    for (const area of explicitAreas(input)) {
      const value =
        area.id === prefs.focus?.id
          ? 10
          : (area.id.startsWith("goal:") ? 1 : 0) + (prefs.ratings.get(area.id) ?? 0);
      sources.push({ item: input.item, area, value });
    }
  }
  sources.sort((a, b) => b.value - a.value || a.item.id.localeCompare(b.item.id));
  for (const { item, area } of sources) {
    const queue = [...parents.get(item.id)!];
    for (const id of queue) {
      if (id === item.id || !index.has(id) || stranded.has(id)) continue;
      const list = benefits.get(id) ?? [];
      if (list.length === 4 || list.some((b) => b.area.id === area.id)) continue;
      list.push({ area, via: item.title });
      benefits.set(id, list);
      for (const next of parents.get(id) ?? []) queue.push(next);
    }
  }
  return benefits;
}

// Extra labels can't pile up votes: use the strongest weight on each side.
// Inferred tags can match a known preference, but never generate a question.
function alignment(input: PriorityInput, prefs: Preferences, benefits: Benefit[]) {
  const direct = areasOf(input);
  const indirect = benefits.filter((b) => !direct.some((a) => a.id === b.area.id));
  const areas = [
    ...(input.item.inferredTags ? (input.goals ?? []) : direct),
    ...indirect.map((b) => b.area),
  ];
  const all = [...direct, ...indirect.map((b) => b.area)];
  const focus = all.find((a) => a.id === prefs.focus?.id);
  let strongest: PriorityArea | undefined,
    positive = 0,
    negative = 0;
  for (const area of all) {
    const automatic =
      input.item.inferredTags && area.id.startsWith("tag:") && direct.includes(area);
    const value = (prefs.ratings.get(area.id) ?? 0) * (automatic ? 0.5 : 1);
    if (value > positive) {
      strongest = area;
      positive = value;
    }
    negative = Math.min(negative, value);
  }
  const weight = positive + negative;
  const preferred = focus ?? (weight > 0 ? strongest : undefined);
  const benefit =
    indirect.find((b) => b.area.id === preferred?.id) ??
    (!input.supports ? indirect.find((b) => b.area.id.startsWith("goal:")) : undefined);
  const goal =
    preferred?.id.startsWith("goal:") && direct.includes(preferred)
      ? preferred.label
      : input.supports;
  return { areas, focus, preferred, goal, weight, benefit };
}

type ReadyContext = {
  ctx: DayContext;
  calendar: Calendar;
  prefs: Preferences;
  assigned?: string | null;
  live: boolean;
  deadline: number;
  pressure?: Pressure;
  limit?: Pressure["earlier"];
  opens: number;
  benefits: Benefit[];
  unbooked?: number;
};

function rankReady(input: PriorityInput, context: ReadyContext): Ranked {
  const { ctx, calendar, prefs, assigned, live, deadline, pressure, opens } = context;
  const { item, history } = input;
  const { id, title, revision, tags = [] } = item;
  const { areas, focus, preferred, goal, weight, benefit } = alignment(
    input,
    prefs,
    context.benefits,
  );
  const minutes = context.unbooked ?? estimate(input);
  const habit =
    item.schedule &&
    assigned === ctx.day &&
    (item.recurrence || item.seriesId) &&
    !item.recurrence?.afterCompletion;
  const gap = calendar.gap;
  const fits = minutes !== null && minutes <= gap;
  const needsLater = !fits && gap < Infinity;
  const overdue = deadline <= ctx.now;
  const slack = pressure?.slack ?? Infinity;
  const urgent = slack <= 15;
  const guard = pressure && slack >= 0 ? pressure.earlier : context.limit;
  const delayRisk = guard && minutes !== null && minutes > guard.spare;
  const shortfall = slack < 0;
  // Respect accepted sessions and protect the last viable opportunity for a
  // deadline. A task too long for this gap can still be started if waiting
  // through the next commitment would leave too little time to finish.
  const startNow = !!pressure && minutes !== null && gap > 0 && slack < gap && needsLater;
  let group: number = band.flexible;
  if (live) group = band.scheduled;
  else if (delayRisk) group = band.displacesDeadline;
  else if (urgent && !shortfall) group = band.lastOpening;
  else if (startNow || urgent) group = band.atRisk;
  else if (needsLater) group = band.later;

  // Add bounded evidence of value within a feasibility band. Urgency depends on
  // remaining usable time rather than the mere presence of a "due today" flag.
  const timing = pressure ? 8 + 32 / (1 + Math.max(0, slack) / 90) : 0;
  const leverage = opens ? Math.min(18, 8 + 4 * Math.log2(opens)) : 0;
  const intention =
    (assigned ? 8 : 0) + (habit ? 10 : 0) + (goal || benefit?.area.id.startsWith("goal:") ? 12 : 0);
  const personal = focus ? 100 : weight * preferenceScale;
  const score = timing + leverage + intention + (overdue ? 24 : 0) + personal;

  const inherited = pressure && pressure.target.id !== id;
  let reason: string;
  if (live) reason = calendar.opening > ctx.now ? "Scheduled after your event" : "Scheduled now";
  else if (inherited) reason = "Needed for " + pressure.target.title;
  else if (pressure?.kind === "window") reason = "Scheduled window";
  else if (overdue) reason = "Overdue";
  else if (deadline <= ctx.midnight) reason = "Due today";
  else if (deadline <= ctx.end) reason = "Due tomorrow";
  else if (benefit) reason = "Needed for " + benefit.via;
  else if (opens) reason = "Opens " + opens + (opens === 1 ? " task" : " tasks");
  else if (habit) reason = "Habit scheduled today";
  else if (goal) reason = "Supports a goal";
  else if (assigned && (assigned < ctx.day || item.carriedFrom?.length)) reason = "Carried forward";
  else reason = assigned ? "On today’s list" : "Ready from backlog";

  const notes = [reason];
  if (!live) {
    if (shortfall) notes.push("About " + Math.ceil(-slack) + " min short");
    else if (pressure?.conflict)
      notes.push("Deadlines compete for " + Math.ceil(pressure.conflict) + " min");
    else if (delayRisk) notes.push("Leave time for " + guard.target.title);
    else if (context.unbooked) notes.push(context.unbooked + " min still unbooked");
    else if (startNow) notes.push("Start before " + calendar.next!.item.title);
    else if (slack <= 15 && !pressure?.uncertain)
      notes.push(slack < 1 ? "No time to spare" : Math.floor(slack) + " min to spare");
    else if (focus) notes.push("Today's focus · " + focus.label);
    else if (preferred) notes.push("You prioritize " + preferred.label);
    if (!delayRisk && !shortfall && gap > 0 && gap < Infinity && fits)
      notes.push(
        calendar.next?.item.kind === "event"
          ? "Fits before your event"
          : "Fits before scheduled work",
      );
    else if (needsLater && !startNow && !shortfall && gap > 0)
      notes.push(minutes === null ? "Duration unknown" : "Needs a longer opening");
  }
  if (history && estimate(input) !== item.durationMinutes)
    notes.push("Based on " + history.samples + " logged sessions");
  return {
    row: { id, title, revision, minutes, tags, goal, reason: notes.join(" · ") },
    areas,
    score,
    band: group,
    deadline: pressure?.by ?? deadline,
    comparable: group === band.flexible && areas.length > 0,
  };
}

function compare(a: Ranked, b: Ranked) {
  // A personal preference cannot displace a time-critical prerequisite with
  // an earlier cutoff. Stable tie breaks keep repeat reads in the same order.
  return (
    a.band - b.band ||
    (a.band <= band.atRisk ? a.deadline - b.deadline : 0) ||
    b.score - a.score ||
    a.deadline - b.deadline ||
    a.row.title.localeCompare(b.row.title) ||
    a.row.id.localeCompare(b.row.id)
  );
}

function rank(
  inputs: PriorityInput[],
  ctx: DayContext,
  { profile = emptyProfile(), tuning = false }: Options,
): Omit<Priorities, "mail"> {
  const { now, day, midnight } = ctx;
  const prefs = preferencesFor(profile, day, now);
  const calendar = availability(inputs, ctx);
  const graph = deadlinePressure(inputs, ctx, calendar);
  const { pressure, due, limit } = graph;
  const benefits = downstreamBenefits(graph, prefs);
  const ranked: Ranked[] = [],
    blocked: Priorities["blocked"] = [];
  const areas = new Map<string, PriorityArea>();
  const unlocks = new Map<string, number>();
  const blockers = new Map<string, string>();
  for (const { item, prerequisites, openChildren } of inputs) {
    if (item.status !== "planned" || item.kind !== "task" || openChildren) continue;
    const pending = prerequisites.filter((p) => waitingOn(p, ctx));
    if (!pending.length) continue;
    blockers.set(item.id, pending[0].title);
    if (pending.length === 1 && pending[0].kind === "task") {
      const id = pending[0].id;
      unlocks.set(id, (unlocks.get(id) ?? 0) + 1);
    }
  }
  for (const input of inputs) {
    const { item, openChildren } = input;
    if (item.status !== "planned" || item.kind !== "task" || openChildren) continue;
    const { id, title, schedule } = item;
    const assigned = schedule?.type === "day" ? schedule.date : item.currentDay;
    if (assigned && assigned > day) continue;
    const sessions = [
      ...(item.workSessions ?? []),
      ...(schedule && schedule.type !== "day" ? [schedule] : []),
    ];
    const at = calendar.opening;
    const active = sessions.filter((s) => Date.parse(s.start) <= at && at < Date.parse(s.end));
    if (!active.length && (item.seriesId || item.recurrence) && assigned && assigned < day)
      continue;
    const unbooked = !active.length ? graph.unbooked.get(id) : undefined;
    if (!active.length && sessions.some((s) => Date.parse(s.start) > at)) {
      // Don't surface a future booking early. Only the unreserved portion is
      // actionable, and only when waiting would threaten its cutoff.
      if (
        !unbooked ||
        (schedule && schedule.type !== "day" && Date.parse(schedule.start) > at) ||
        (pressure.get(id)?.slack ?? Infinity) >= calendar.gap
      )
        continue;
    }
    const live = active.some((s) => s.type === "fixed" && Date.parse(s.end) > calendar.opening);
    const deadline = due.get(id) ?? Infinity;
    if ((item.recurrence || item.seriesId) && !assigned && deadline > midnight && !active.length)
      continue;
    const blocker = blockers.get(id);
    if (blocker) {
      if (blocked.length < 3) blocked.push({ id, title, blocker });
      continue;
    }
    const row = rankReady(input, {
      ctx,
      calendar,
      prefs,
      assigned,
      live,
      deadline,
      limit,
      unbooked,
      benefits: benefits.get(id) ?? [],
      pressure: pressure.get(id),
      opens: unlocks.get(id) ?? 0,
    });
    ranked.push(row);
  }
  ranked.sort(compare);
  if (tuning) {
    for (const row of ranked) {
      for (const area of row.areas)
        if (!areas.has(area.id) && areas.size < 64) areas.set(area.id, area);
    }
  }
  const visible = ranked.slice(0, 5);
  // Only search for a later contiguous slot for a visible deferred suggestion.
  // The calendar remains untouched even if we find one.
  for (const suggestion of visible) {
    const { row, deadline } = suggestion;
    if (suggestion.band !== band.later || row.minutes === null) continue;
    const slot = calendar.nextOpenSlot(row.minutes, deadline);
    if (slot !== undefined) {
      const clock = new Date(slot).toLocaleTimeString("en-US", {
        timeZone: ctx.zone,
        hour: "numeric",
        minute: "2-digit",
      });
      row.reason += " · Opening at " + clock;
    }
  }
  return {
    day,
    ready: visible.map((r) => r.row),
    blocked,
    commitment: calendar.commitment,
    nextChange: calendar.nextChange(),
    ...(calendar.opening > now ? { availableAt: new Date(calendar.opening).toISOString() } : {}),
    ...(tuning
      ? { tuning: tuningFor(ranked, areas, profile, prefs, day, now, calendar.opening === now) }
      : {}),
  };
}

// Kept pure so a policy can be evaluated against a frozen planner state.
export function prioritize(
  inputs: PriorityInput[],
  zone: string,
  now: number,
  options: Options = {},
) {
  return rank(inputs, dayContext(zone, now), options);
}

export class PlannerPriorities {
  constructor(private readonly store: PriorityStore) {}

  private load(ctx: DayContext) {
    return {
      inputs: this.store.candidates(
        ctx.day,
        ctx.tomorrow,
        new Date(ctx.end).toISOString(),
        ctx.now,
      ),
      profile: this.store.profile() ?? emptyProfile(),
      mail: this.store.mail(ctx.now),
    };
  }

  read(zone: string, now = Date.now(), tuning = false): Priorities {
    const ctx = dayContext(zone, now);
    const { inputs, profile, mail } = this.load(ctx);
    return { ...rank(inputs, ctx, { profile, tuning }), mail };
  }

  feedback(feedback: PriorityFeedback, now = Date.now()): Priorities {
    const ctx = dayContext(feedback.timeZone, now);
    const { inputs, profile, mail } = this.load(ctx);
    const current = rank(inputs, ctx, { profile, tuning: true }).tuning!;
    const next = applyFeedback(profile, feedback, current, ctx.day, ctx.midnight, now);
    const result = rank(inputs, ctx, { profile: next, tuning: true });
    if (!this.store.saveProfile(next)) throw new PlannerError(409, "Check your latest priorities.");
    return { ...result, mail };
  }
}
