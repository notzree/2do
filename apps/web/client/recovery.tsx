import "./recovery.css";
import { createContext, useContext, type ReactNode } from "react";
import { Activity, ChevronDown, Heart, Moon } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { RecoveryDay, RecoveryMetric } from "@2do/api/connectors";
import { api } from "./query.ts";

const RecoveryContext = createContext<RecoveryDay[]>([]);
const labels: Record<RecoveryMetric, string> = {
  steps:"Steps",averageHr:"Average HR",
  sleep: "Sleep",
  restingHr: "Resting HR",
  hrv: "HRV",
};
const icons = {steps:Activity,averageHr:Heart, sleep: Moon, restingHr: Heart, hrv: Activity };
function measurement(metric: RecoveryMetric, value: number) {
  const rounded = Math.round(value);
  if (metric === "sleep")
    return { value: Math.floor(rounded / 60) + "h " + (rounded % 60), unit: "m" };
  return { value: rounded, unit: metric === "hrv" ? "ms" : metric==="steps"?"steps":"bpm" };
}
export function RecoveryRange({
  from,
  to,
  children,
}: {
  from: string;
  to: string;
  children: ReactNode;
}) {
  const result = useQuery({
    queryKey: ["planner", "recovery", from, to],
    queryFn: async () =>
      (
        await api.GET("/api/connections/google-health/recovery", {
          params: { query: { from, to } },
        })
      ).data ?? [],
    refetchInterval: 60000,
  });
  return <RecoveryContext.Provider value={result.data ?? []}>{children}</RecoveryContext.Provider>;
}
export function RecoverySummary({ day }: { day: string }) {
  const rows = useContext(RecoveryContext).find((r) => r.day === day)?.readings;
  if (!rows?.length) return null;
  const readings = (["sleep", "restingHr", "hrv"] as const).flatMap(
    (metric) => rows.find((row) => row.metric === metric) ?? [],
  );
  if(!readings.length)return null;
  const synced = new Date(Math.min(...readings.map((r) => r.synced)));
  return (
    <section className="recovery-summary" aria-label={"Fitbit health stats for " + day}>
      <dl className="recovery-stats">
        {readings.map(({ metric, value, median }) => {
          const Icon = icons[metric];
          const reading = measurement(metric, value);
          const baseline = median === null ? null : measurement(metric, median);
          return (
            <div key={metric} className="recovery-stat">
              <dt>
                <Icon size={14} aria-hidden="true" />
                {labels[metric]}
              </dt>
              <dd>
                <strong>{reading.value}</strong>
                <span>{reading.unit}</span>
              </dd>
              <dd className="recovery-usual">
                {baseline
                  ? `Usual ${baseline.value}${metric === "sleep" ? "" : " "}${baseline.unit}`
                  : "Building baseline"}
              </dd>
            </div>
          );
        })}
      </dl>
      <details className="recovery-baseline">
        <summary>
          Fitbit details <ChevronDown size={13} aria-hidden="true" />
        </summary>
        <p>Usual is the median of the previous 28 days, once at least 7 days have readings.</p>
        <dl>
          {readings.map((r) => (
            <div key={r.metric}>
              <dt>{labels[r.metric]}</dt>
              <dd>{r.samples}/28 days</dd>
            </div>
          ))}
        </dl>
        <p>
          Synced{" "}
          <time dateTime={synced.toISOString()}>
            {synced.toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })}
          </time>
        </p>
      </details>
    </section>
  );
}
