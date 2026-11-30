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
