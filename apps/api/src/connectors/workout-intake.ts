import type {
  RecordedWorkout,
  WorkoutSource,
  WorkoutSweepWindow,
} from "../interfaces/connectors.ts";

const day = 86_400_000;
const dateAt = (time: number) => new Date(time).toISOString().slice(0, 10);

type Scan = {
  id: string;
  epoch: string;
  earliest: string;
  from: string;
  to: string;
  page?: string;
  recent?: { from: string; to: string };
};
const fullScan = "workout-scan"; // The original cursor is always safe for a full sweep.
const recentScan = "workout-recent-scan";
export function resetWorkoutScan(kv: DurableObjectStorage["kv"]) {
  kv.delete(fullScan);
  kv.delete(recentScan);
}

function windowEnding(to: string, earliest: string) {
  const from = dateAt(Date.parse(to) - 30 * day);
  return from < earliest ? earliest : from;
}

// Persist the frozen civil-date window and page cursor. A lost planner RPC response is
// safe to replay. Older stored scans have no recent window and finish as full scans.
export async function importWorkoutPage(
  kv: DurableObjectStorage["kv"],
  source: WorkoutSource,
  installed: number,
  epoch: string,
  apply: (
    scan: string,
    workouts: RecordedWorkout[],
    fullSweepComplete: boolean,
    window?: WorkoutSweepWindow,
  ) => Promise<boolean>,
) {
  const full = kv.get<Scan>(fullScan);
  let scan = full ?? kv.get<Scan>(recentScan);
  if (full) kv.delete(recentScan);
  if (!scan || scan.epoch !== epoch) {
    if (scan) resetWorkoutScan(kv);
    const now = Date.now();
    const today = Date.parse(dateAt(now));
    const to = dateAt(today + 2 * day);
    const lastFull = kv.get<number>("workout-last-full");
    if (lastFull !== undefined && now - lastFull < 7 * day) {
      const start = today - 6 * day;
      // Google filters by the device's civil date. Fetch a guard day on either side
      // so every workout in the UTC deletion window was included, even across travel.
      const from = dateAt(start - day);
      scan = {
        id: crypto.randomUUID(),
        epoch,
        earliest: from,
        from,
        to,
        recent: { from: new Date(start).toISOString(), to: new Date(today + day).toISOString() },
      };
    } else {
      const earliest = dateAt(installed - 30 * day);
      scan = { id: crypto.randomUUID(), epoch, earliest, to, from: windowEnding(to, earliest) };
    }
    kv.put(scan.recent ? recentScan : fullScan, scan);
  }
  const key = scan.recent ? recentScan : fullScan;
  const page = await source.workouts(scan.from, scan.to, scan.page);
  const complete = !page.nextPage && scan.from === scan.earliest;
  const window = scan.recent && {
    ...scan.recent,
    complete,
    singlePage: !scan.page && !page.nextPage,
  };
  // An older planner only understands the full-sweep boolean. Keep it false for recent windows.
  if (!(await apply(scan.id, page.workouts, !window && complete, window))) {
    kv.delete(key);
    return "paused";
  }
  if (complete) {
    if (!scan.recent) kv.put("workout-last-full", Date.now());
    kv.delete(key);
    return "complete";
  }
  kv.put(
    key,
    page.nextPage
      ? { ...scan, page: page.nextPage }
      : { ...scan, to: scan.from, from: windowEnding(scan.from, scan.earliest), page: undefined },
  );
  return "continue";
}
