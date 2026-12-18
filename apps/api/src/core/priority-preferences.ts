import type { PriorityArea, PriorityFeedback, PriorityTuning } from "../interfaces/priorities.ts";
import { PlannerError } from "./planner-error.ts";

type Rating = PriorityArea & { weight: number; answers: number; updated: number };
export type PriorityProfile = {
  revision: number;
  muted: boolean;
  focus: { area: PriorityArea; day: string; until: number } | null;
  ratings: Rating[];
  recent: { day: string; at: number; pair: string }[];
};

export const emptyProfile = (): PriorityProfile => ({
  revision: 0,
  muted: false,
  focus: null,
  ratings: [],
  recent: [],
});

const dayMs = 86_400_000;
const pairKey = (a: string, b: string) => JSON.stringify([a, b].sort());
// These are conservative product defaults, not effect sizes from a study.
// A stale preference gradually returns to neutral. Reads never mutate it.
function weightAt(rating: Rating, now: number) {
  return rating.weight * 2 ** (-Math.max(0, now - rating.updated) / (60 * dayMs));
}

export function preferencesFor(profile: PriorityProfile, day: string, now: number) {
  const focus = profile.focus?.day === day && profile.focus.until > now ? profile.focus.area : null;
  const ratings = new Map(profile.ratings.map((r) => [r.id, weightAt(r, now)]));
  return { focus, ratings };
}

export type Preferences = ReturnType<typeof preferencesFor>;
export type Comparable = {
  areas: PriorityArea[];
  score: number;
  band: number;
  comparable: boolean;
};
const gain = 1.2;
export const preferenceScale = 15;

function comparePair(
  ranked: Comparable[],
  profile: PriorityProfile,
  day: string,
  now: number,
): PriorityTuning["question"] {
  const first = ranked[0];
  if (!first?.comparable || profile.muted || profile.recent.some((r) => r.day === day)) return null;
  const recent = new Set(profile.recent.filter((r) => now - r.at < 14 * dayMs).map((r) => r.pair));
  // A question is worth asking only if the alternative can realistically win.
  // Don't ask about a shared area (e.g. two school tasks) or arbitrary backlog pairs.
  for (const other of ranked.slice(1, 5)) {
    if (
      !other.comparable ||
      first.band !== other.band ||
      first.score - other.score > gain * preferenceScale
    )
      continue;
    const left = first.areas.find((a) => !other.areas.some((b) => a.id === b.id));
    const right = other.areas.find((a) => !first.areas.some((b) => a.id === b.id));
    if (!left || !right || left.label === right.label || recent.has(pairKey(left.id, right.id)))
      continue;
    // Keep the recommendation from consistently being the first answer button.
    return left.id < right.id ? { left, right } : { left: right, right: left };
  }
  return null;
}

export function tuningFor(
  ranked: Comparable[],
  areas: Map<string, PriorityArea>,
  profile: PriorityProfile,
  prefs: Preferences,
  day: string,
  now: number,
  allowQuestion: boolean,
): PriorityTuning {
  const focus = prefs.focus && (areas.get(prefs.focus.id) ?? prefs.focus);
  const learned = profile.ratings
    .map(({ id, label, answers }) => ({
      id,
      label: areas.get(id)?.label ?? label,
      answers,
      weight: Math.round((prefs.ratings.get(id) ?? 0) * 100) / 100,
    }))
    .sort((a, b) => b.weight - a.weight || a.label.localeCompare(b.label));
  return {
    revision: profile.revision,
    muted: profile.muted,
    focus,
    areas: [...areas.values()].sort((a, b) => a.label.localeCompare(b.label)),
    question: !focus && allowQuestion ? comparePair(ranked, profile, day, now) : null,
    learned,
  };
}

function stale(): never {
  throw new PlannerError(409, "Your priorities changed. Check the latest suggestions.");
}

// One online Bradley–Terry update per explicit comparison. A tie pulls two
// ratings together. Completion, missing data, skips and one-day focus do not train.
function learn(
  profile: PriorityProfile,
  left: PriorityArea,
  right: PriorityArea,
  result: number,
  now: number,
) {
  const old = (a: PriorityArea) => profile.ratings.find((r) => r.id === a.id);
  const value = (a: PriorityArea) => {
    const r = old(a);
    return r ? weightAt(r, now) : 0;
  };
  const predicted = 1 / (1 + Math.exp(value(right) - value(left)));
  const delta = gain * (result - predicted);
  const adjust = (area: PriorityArea, change: number): Rating => ({
    ...area,
    weight: Math.max(-2, Math.min(2, value(area) + change)),
    answers: (old(area)?.answers ?? 0) + 1,
    updated: now,
  });
  return [
    adjust(left, delta),
    adjust(right, -delta),
    ...profile.ratings.filter((r) => r.id !== left.id && r.id !== right.id),
  ].slice(0, 64);
}

export function applyFeedback(
  profile: PriorityProfile,
  feedback: PriorityFeedback,
  current: PriorityTuning,
  day: string,
  midnight: number,
  now: number,
): PriorityProfile {
  if (profile.revision !== feedback.revision || feedback.day !== day) stale();
  const next = { ...profile, revision: profile.revision + 1 };
  switch (feedback.action) {
    case "mute":
      next.muted = feedback.muted;
      break;
    case "reset":
      next.ratings = [];
      // Retain only the daily prompt limit, without storing the prior pair.
      next.recent = profile.recent.filter((r) => r.day === day).map((r) => ({ ...r, pair: "" }));
      break;
    case "focus": {
      const area = current.areas.find((a) => a.id === feedback.id);
      if (feedback.id !== null && !area) stale();
      next.focus = area ? { area, day, until: midnight } : null;
      break;
    }
    case "compare": {
      const question = current.question;
      if (!question || question.left.id !== feedback.left || question.right.id !== feedback.right)
        stale();
      const { left, right } = question;
      next.recent = [
        { day, at: now, pair: pairKey(left.id, right.id) },
        ...profile.recent.filter((r) => now - r.at < 14 * dayMs),
      ].slice(0, 16);
      if (feedback.answer !== "skip") {
        const result = feedback.answer === "left" ? 1 : feedback.answer === "right" ? 0 : 0.5;
        next.ratings = learn(profile, left, right, result, now);
      }
      break;
    }
  }
  return next;
}
