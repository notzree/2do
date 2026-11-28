import "./recovery.css";
import { createContext, useContext, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { RecoveryDay, RecoveryMetric } from "@2do/api/connectors";
import { api } from "./query.ts";

const RecoveryContext = createContext<RecoveryDay[]>([]);
const labels: Record<RecoveryMetric, string> = {
  sleep: "Sleep",
  restingHr: "Resting HR",
  hrv: "HRV",
};
function format(metric: RecoveryMetric, value: number) {
  if (metric === "sleep") return Math.floor(value / 60) + "h " + Math.round(value % 60) + "m";
  return Math.round(value) + (metric === "hrv" ? " ms" : " bpm");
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
  const sleep = rows.find((r) => r.metric === "sleep");
  const vital = rows.find((r) => r.metric === "restingHr") ?? rows.find((r) => r.metric === "hrv");
  const delta = vital && vital.median !== null ? Math.round(vital.value - vital.median) : null;
  const headline = [
    sleep && format("sleep", sleep.value) + " sleep",
    vital &&
      labels[vital.metric] +
        " " +
        (delta === null
          ? format(vital.metric, vital.value)
          : delta === 0
            ? "at usual level"
            : format(vital.metric, Math.abs(delta)) +
              (delta > 0 ? " above usual" : " below usual")),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <details className="recovery-summary">
      <summary aria-label={"Recovery for " + day + ": " + headline}>{headline}</summary>
      <dl>
        {rows.map((r) => (
          <div key={r.metric}>
            <dt>{labels[r.metric]}</dt>
            <dd>
              {format(r.metric, r.value)}
              {r.median !== null && " · usual " + format(r.metric, r.median)}{" "}
              <small>({r.samples} of 28 prior days)</small>
            </dd>
          </div>
        ))}
      </dl>
      <small>
        Fitbit · Updated {new Date(Math.min(...rows.map((r) => r.synced))).toLocaleString()}. Usual
        is the median of at least seven readings.
      </small>
    </details>
  );
}
