export type HabitMinutes = { minutes: number; samples: number };
export type HabitSample = { seriesId: string; taskId: string; minutes: number };

const minimum = 3;
const latest = 12;

// The store returns newest first. A correction, second metric or duplicate
// join must never make one task count as more than one occurrence.
export function estimateHabitMinutes(recent: Iterable<HabitSample>) {
  const groups = new Map<string, Map<string, number>>();
  for (const { seriesId, taskId, minutes } of recent) {
    if (!Number.isFinite(minutes) || minutes <= 0) continue;
    const samples = groups.get(seriesId) ?? new Map<string, number>();
    if (samples.size === latest || samples.has(taskId)) continue;
    samples.set(taskId, minutes);
    groups.set(seriesId, samples);
  }
  const estimates = new Map<string, HabitMinutes>();
  for (const [seriesId, samples] of groups) {
    if (samples.size < minimum) continue;
    const sorted = [...samples.values()].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    // A single unusually short session should not make a habit look like it
    // will fit. Round partial minutes up for comparison with a calendar gap.
    const lower = sorted[Math.floor((sorted.length - 1) / 2)];
    const median = lower + (sorted[middle] - lower) / 2;
    estimates.set(seriesId, { minutes: Math.ceil(median), samples: sorted.length });
  }
  return estimates;
}
