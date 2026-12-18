// TanStack Query structurally shares identical JSON responses. Changed task data
// gets a fresh fast interval; discarded cache entries do not retain a timer here.
const busySince = new WeakMap<object, number>();

export function taskPollInterval(
  data: object | undefined,
  pending: boolean | undefined,
  failed: boolean,
) {
  if (!data || !pending) return false;
  const now = Date.now();
  let since = busySince.get(data);
  if (since === undefined) {
    since = now;
    busySince.set(data, since);
  }
  if (failed) return 30_000;
  const age = now - since;
  if (age < 6_000) return 1_500;
  if (age < 30_000) return 5_000;
  return 15_000;
}

type CaptureState = {
  classification?: string;
  classificationResumeAt?: number;
  extracting?: boolean;
};

// A provider reset shouldn't keep every visible week polling all night.
// Independent workflow jobs can still progress during a classification pause.
export function capturePollInterval(
  data: CaptureState | CaptureState[] | undefined,
  failed: boolean,
  workflowPending = false,
) {
  if (!data) return false;
  const rows = Array.isArray(data) ? data : [data];
  const active =
    workflowPending ||
    rows.some((r) => r.extracting || (r.classification === "pending" && !r.classificationResumeAt));
  if (active) return taskPollInterval(data, true, failed);
  let next = Infinity;
  for (const row of rows)
    if (row.classification === "pending" && row.classificationResumeAt)
      next = Math.min(next, row.classificationResumeAt);
  if (!Number.isFinite(next)) return false;
  return Math.min(86_400_000, Math.max(failed ? 30_000 : 5_000, next - Date.now() + 2_000));
}

export const captureResumeLabel = (at: number) =>
  "AI queued until " +
  new Date(at).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
