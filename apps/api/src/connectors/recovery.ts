import { health, type health_v4 } from "@googleapis/health";
import type { OAuth2Client } from "google-auth-library";
import type { RecoveryDay, RecoveryMetric } from "../interfaces/connectors.ts";
import { invalidGoogleGrant } from "./auth.ts";

const dayMs = 86_400_000;
const dateAt = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const sleepScope = "https://www.googleapis.com/auth/googlehealth.sleep.readonly";
export const vitalsScope =
  "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly";
const activityScope = "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly";
const feeds = {
  steps: { type: "steps", scope: activityScope },
  averageHr: { type: "heart-rate", scope: vitalsScope },
  sleep: {
    type: "sleep",
    filter: "sleep.interval.civil_end_time",
    fields: "sleep(interval(civilEndTime),metadata(mainSleep),summary(minutesAsleep))",
    scope: sleepScope,
  },
  restingHr: {
    type: "daily-resting-heart-rate",
    filter: "daily_resting_heart_rate.date",
    fields: "dailyRestingHeartRate(date,beatsPerMinute)",
    scope: vitalsScope,
  },
  hrv: {
    type: "daily-heart-rate-variability",
    filter: "daily_heart_rate_variability.date",
    fields: "dailyHeartRateVariability(date,averageHeartRateVariabilityMilliseconds)",
    scope: vitalsScope,
  },
} as const;
type Sample = { metric: RecoveryMetric; day: string; value: number; synced: number };
type Scan = {
  from: string;
  to: string;
  full: boolean;
  page?: string;
  chunk?: string;
  values: Record<string, number>;
};

function sample(metric: RecoveryMetric, point: health_v4.Schema$ReconciledDataPoint) {
  const sleep = point.sleep;
  const hr = point.dailyRestingHeartRate;
  const hrv = point.dailyHeartRateVariability;
  const date =
    metric === "sleep"
      ? sleep?.interval?.civilEndTime?.date
      : metric === "restingHr"
        ? hr?.date
        : hrv?.date;
  const raw =
    metric === "sleep"
      ? sleep?.metadata?.mainSleep && sleep.summary?.minutesAsleep
      : metric === "restingHr"
        ? hr?.beatsPerMinute
        : hrv?.averageHeartRateVariabilityMilliseconds;
  if (raw === false || raw == null || !date?.year || !date.month || !date.day) return;
  const value = Number(raw);
  if (Number.isFinite(value) && value >= 0)
    return { day: dateAt(Date.UTC(date.year, date.month - 1, date.day)), value };
}
export class RecoveryStore {
  constructor(private readonly storage: DurableObjectStorage) {
    storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS health_recovery(metric TEXT,day TEXT,value REAL NOT NULL,synced INTEGER NOT NULL,PRIMARY KEY(metric,day))",
    );
  }
  restrict(permissions: string[], recovery = true, activity = false) {
    for (const [key, feed] of Object.entries(feeds)) {
      if (
        permissions.includes(feed.scope) &&
        (key === "steps" || key === "averageHr" ? activity : recovery)
      )
        continue;
      this.storage.sql.exec("DELETE FROM health_recovery WHERE metric=?", key);
      this.storage.kv.delete("recovery-scan/" + key);
      this.storage.kv.delete("recovery-next/" + key);
      this.storage.kv.delete("recovery-full/" + key);
    }
  }
  async sync(
    auth: OAuth2Client,
    permissions: string[],
    now: number,
    recovery = true,
    activity = false,
  ) {
    const source = health({ version: "v4", auth, timeout: 15000, retry: false }).users.dataTypes
      .dataPoints;
    let next = now + 900000;
    let error = false;
    for (const metric of Object.keys(feeds) as RecoveryMetric[]) {
      const feed = feeds[metric];
      if (
        !permissions.includes(feed.scope) ||
        !(metric === "steps" || metric === "averageHr" ? activity : recovery)
      )
        continue;
      const key = "recovery-scan/" + metric;
      const clock = "recovery-next/" + metric;
      const due = this.storage.kv.get<number>(clock) ?? now;
      if (due > now) {
        next = Math.min(next, due);
        continue;
      }
      // Preserve each complete snapshot until all pages of its replacement arrive.
      const full = now - (this.storage.kv.get<number>("recovery-full/" + metric) ?? 0) >= 7 * dayMs;
      const scan = this.storage.kv.get<Scan>(key) ?? {
        from: dateAt(now - (full ? 89 : 7) * dayMs),
        to: dateAt(now + 2 * dayMs),
        values: {},
        full,
      };
      try {
        let pageToken: string | null | undefined;
        if (metric === "steps" || metric === "averageHr") {
          const civil = (day: string) => {
            const [year, month, date] = day.split("-").map(Number);
            return { date: { year, month, day: date } };
          };
          // Heart-rate rollups support fourteen civil days per request. Advance
          // the same bounded scan across chunks before replacing stored readings.
          const from = scan.chunk ?? scan.from;
          const to = [
            dateAt(Date.parse(from) + (metric === "steps" ? 90 : 14) * dayMs),
            scan.to,
          ].sort()[0];
          const { data } = await source.dailyRollUp({
            parent: "users/me/dataTypes/" + feed.type,
            requestBody: {
              dataSourceFamily: "users/me/dataSourceFamilies/google-wearables",
              windowSizeDays: 1,
              range: { start: civil(from), end: civil(to) },
              pageToken: scan.page,
            },
          });
          for (const point of data.rollupDataPoints ?? []) {
            const d = point.civilStartTime?.date;
            const value =
              metric === "steps" ? point.steps?.countSum : point.heartRate?.beatsPerMinuteAvg;
            if (
              d?.year &&
              d.month &&
              d.day &&
              value != null &&
              Number.isFinite(Number(value)) &&
              Number(value) >= 0
            ) {
              const key = dateAt(Date.UTC(d.year, d.month - 1, d.day));
              if (key >= from && key < to) scan.values[key] = Number(value);
            }
          }
          pageToken = data.nextPageToken;
          if (!pageToken && to < scan.to) {
            this.storage.kv.put(key, { ...scan, chunk: to, page: undefined });
            next = now + 1;
            continue;
          }
        } else if ("filter" in feed) {
          const { data } = await source.reconcile({
            parent: "users/me/dataTypes/" + feed.type,
            dataSourceFamily: "users/me/dataSourceFamilies/google-wearables",
            filter:
              feed.filter + ' >= "' + scan.from + '" AND ' + feed.filter + ' < "' + scan.to + '"',
            fields: "nextPageToken,dataPoints(" + feed.fields + ")",
            pageSize: 100,
            pageToken: scan.page,
          });
          for (const p of data.dataPoints ?? []) {
            const row = sample(metric, p);
            if (row && row.day >= scan.from && row.day < scan.to) scan.values[row.day] = row.value;
          }
          pageToken = data.nextPageToken;
        }
        this.storage.transactionSync(() => {
          if (pageToken) {
            this.storage.kv.put(key, { ...scan, page: pageToken });
            next = now + 1;
            return;
          }
          this.storage.sql.exec(
            "DELETE FROM health_recovery WHERE metric=? AND day>=? AND day<?",
            metric,
            scan.from,
            scan.to,
          );
          for (const [day, value] of Object.entries(scan.values))
            this.storage.sql.exec(
              "INSERT INTO health_recovery VALUES(?,?,?,?)",
              metric,
              day,
              value,
              now,
            );
          if (scan.full) this.storage.kv.put("recovery-full/" + metric, now);
          this.storage.kv.delete(key);
          this.storage.kv.delete("recovery-failures/" + metric);
          this.storage.kv.put(clock, now + 900000);
        });
      } catch (err) {
        if (invalidGoogleGrant(err)) throw err;
        if ((err as { response?: { status?: number } }).response?.status === 400)
          this.storage.kv.delete(key);
        error = true;
        const failureKey = "recovery-failures/" + metric;
        const failures = (this.storage.kv.get<number>(failureKey) ?? 0) + 1;
        this.storage.kv.put(failureKey, failures);
        const headers = (
          err as { response?: { headers?: Headers | Record<string, string | undefined> } }
        )?.response?.headers;
        const retryAfter =
          headers && typeof (headers as Headers).get === "function"
            ? (headers as Headers).get("Retry-After")
            : ((headers as Record<string, string | undefined> | undefined)?.["retry-after"] ??
              (headers as Record<string, string | undefined> | undefined)?.["Retry-After"]);
        const retryAfterMs = retryAfter
          ? /^\d+$/.test(retryAfter)
            ? Number(retryAfter) * 1000
            : Date.parse(retryAfter) - now
          : 0;
        const delay = Math.max(
          Number.isFinite(retryAfterMs) ? retryAfterMs : 0,
          Math.min(3_600_000, 60_000 * 2 ** Math.min(failures - 1, 6)),
        );
        this.storage.kv.put(clock, now + delay);
        next = Math.min(next, now + delay);
      }
    }
    return { delay: Math.max(1, next - now), error };
  }
  days(from: string, to: string): RecoveryDay[] {
    const all = this.storage.sql
      .exec<Sample>(
        "SELECT * FROM health_recovery WHERE day>=? AND day<? ORDER BY day,metric",
        dateAt(Date.parse(from) - 28 * dayMs),
        to,
      )
      .toArray();
    const days = new Map<string, RecoveryDay>();
    for (const row of all) {
      if (row.day < from) continue;
      const start = dateAt(Date.parse(row.day) - 28 * dayMs);
      const prior = all
        .filter((r) => r.metric === row.metric && r.day >= start && r.day < row.day)
        .map((r) => r.value)
        .sort((a, b) => a - b);
      const n = prior.length;
      const median = n < 7 ? null : (prior[Math.floor((n - 1) / 2)] + prior[Math.floor(n / 2)]) / 2;
      const entry = days.get(row.day) ?? { day: row.day, readings: [] };
      entry.readings.push({
        metric: row.metric,
        value: row.value,
        synced: row.synced,
        samples: n,
        median,
      });
      days.set(row.day, entry);
    }
    return [...days.values()];
  }
}
