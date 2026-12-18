import { DailyPriorities } from "./daily-priorities.tsx";
import { AreaBreakdown } from "./area-report.tsx";
import type { Mutate } from "./use-plan.ts";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowUpRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Footprints,
  Heart,
  Utensils,
  Wallet,
} from "lucide-react";
import type { RecoveryDay, RecoveryMetric } from "@2do/api/connectors";
import type { paths } from "./openapi.d.ts";
import { api } from "./query.ts";
import { dayKey, offsetDay, startOfWeek, type WeekStart } from "./calendar.ts";
import "./overview.css";

type Metric =
  paths["/api/planning/overview"]["get"]["responses"][200]["content"]["application/json"]["cards"][number];
const rangeFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const formatDay = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Date(day + "T12:00:00").toLocaleDateString(undefined, options);
const groups: Record<string, typeof Activity> = {
  Planner: CalendarDays,
  Fitness: Footprints,
  Fitbit: Heart,
  Productivity: Clock3,
  Nutrition: Utensils,
  Budgeting: Wallet,
};
const recoveryMetrics: Record<RecoveryMetric, [string, string]> = {
  steps: ["Steps", "steps"],
  averageHr: ["Average daily heart rate", "bpm"],
  restingHr: ["Resting heart rate", "bpm"],
  hrv: ["Heart rate variability", "ms"],
  sleep: ["Sleep per recorded night", "min"],
};
function healthCards(data: RecoveryDay[], from: string): Metric[] {
  return (Object.keys(recoveryMetrics) as RecoveryMetric[]).flatMap((metric) => {
    const [label, unit] = recoveryMetrics[metric];
    const all = data.flatMap((d) =>
      d.readings
        .filter((r) => r.metric === metric)
        .map((r) => ({
          id: metric + d.day,
          title: label,
          taskId: null,
          day: d.day,
          value: r.value,
        })),
    );
    if (!all.length) return [];
    const sources = all.filter((r) => r.day >= from);
    const reduce = (rows: typeof sources) =>
      rows.length
        ? rows.reduce((sum, r) => sum + r.value, 0) / (metric === "steps" ? 1 : rows.length)
        : null;
    return [
      {
        id: "fitbit." + metric,
        label,
        unit,
        group: "Fitbit",
        value: reduce(sources),
        previous: reduce(all.filter((r) => r.day < from)),
        loggedDays: sources.length,
        missing: 0,
        sources,
      },
    ];
  });
}
function value(metric: Metric) {
  return metric.value == null ? "—" : number.format(metric.value);
}
function MetricTrend({
  metric,
  days,
  inspect,
}: {
  metric: Metric;
  days: string[];
  inspect: (id: string) => void;
}) {
  const [selected, setSelected] = useState<string>();
  const totals = new Map<string, number>();
  for (const r of metric.sources)
    if (r.value !== null) totals.set(r.day, (totals.get(r.day) ?? 0) + r.value);
  const max = Math.max(1, ...totals.values());
  const records = metric.sources.filter((r) => !selected || r.day === selected);
  return (
    <section className="overview-trend" aria-label={metric.label + " trend"}>
      <div className="overview-trend-head">
        <h2>{metric.label}</h2>
        <div className="overview-total">
          {value(metric)} <small>{metric.unit}</small>
        </div>
      </div>
      <div
        className="overview-chart"
        role="group"
        aria-label="Daily values. Select a day to see its records."
      >
        {days.map((day, i) => {
          const n = totals.get(day),
            label = formatDay(day, { month: "short", day: "numeric" });
          return (
            <button
              key={day}
              type="button"
              aria-pressed={selected === day}
              title={
                label +
                " · " +
                (n === undefined ? "No records" : number.format(n) + " " + metric.unit)
              }
              aria-label={
                label +
                " · " +
                (n === undefined ? "No records" : number.format(n) + " " + metric.unit)
              }
              onClick={() => setSelected(selected === day ? undefined : day)}
            >
              <span className="overview-bar-track">
                <span
                  className="overview-bar"
                  data-observed={n !== undefined}
                  style={{ height: n === undefined ? "2px" : Math.max(3, (n / max) * 100) + "%" }}
                />
              </span>
              <small>
                {days.length <= 7
                  ? formatDay(day, { weekday: "short" })
                  : i === 0 || i === days.length - 1 || (i + 1) % 5 === 0
                    ? Number(day.slice(-2))
                    : ""}
              </small>
            </button>
          );
        })}
      </div>
      <div className="overview-chart-note">
        <span>
          {metric.loggedDays} of {days.length} days with records
          {metric.missing ? " · " + metric.missing + " incomplete values" : ""}
        </span>
        {metric.previous != null && (
          <span>
            Previous period{" "}
            <strong>
              {number.format(metric.previous)} {metric.unit}
            </strong>
          </span>
        )}
      </div>
      <details className="overview-sources" open={selected ? true : undefined}>
        <summary>
          {selected
            ? formatDay(selected, { weekday: "short", month: "short", day: "numeric" }) + " · "
            : ""}
          {records.length} contributing {records.length === 1 ? "record" : "records"}
        </summary>
        <ul>
          {records.map((r, i) => (
            <li key={r.id + r.day + i}>
              <time>{formatDay(r.day, { month: "short", day: "numeric" })}</time>
              {r.taskId ? (
                <button onClick={() => inspect(r.taskId!)}>
                  {r.title}
                  <ArrowUpRight size={12} />
                </button>
              ) : (
                <span>{r.title}</span>
              )}
              <strong>
                {r.value === null ? "Unknown" : number.format(r.value) + " " + metric.unit}
              </strong>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
function MetricLibrary({
  plugins,
  picked,
  from,
  choose,
}: {
  plugins: Metric[];
  picked?: string;
  from: string;
  choose: (id: string) => void;
}) {
  return (
    <aside className="overview-metrics" aria-label="Activity metrics">
      <h2>Activity metrics</h2>
      {!plugins.length && <p>Enable a plugin in Settings to see its metrics here.</p>}
      {[...new Set(plugins.map((m) => m.group))].map((group) => {
        const Icon = groups[group] ?? Activity,
          items = plugins.filter((m) => m.group === group),
          active = items.filter((m) => m.sources.length);
        return (
          <details key={group + from} open={active.length > 0 || undefined}>
            <summary>
              <Icon size={16} />
              <strong>{group}</strong>
              <small>{active.length ? active.length + " recorded" : "No records"}</small>
            </summary>
            {items.map((m) => (
              <button
                className="overview-metric"
                key={m.id}
                aria-pressed={picked === m.id}
                onClick={() => choose(m.id)}
              >
                <span>{m.label}</span>
                <b>
                  {value(m)} <small>{m.value != null && m.unit}</small>
                </b>
              </button>
            ))}
          </details>
        );
      })}
    </aside>
  );
}
function PlannerTotals({
  cards,
  chosen,
  select,
}: {
  cards: Metric[];
  chosen?: string;
  select: (id: string) => void;
}) {
  return (
    <div className="overview-summary">
      {cards.map(m => (
        <button key={m.id} aria-pressed={m.id === chosen} onClick={() => select(m.id)}>
          <span>{m.label}</span>
          <strong>{value(m)}</strong>
          {m.value == null ? <small>History unavailable for this period</small> :
            m.previous != null && <small>Previous period · {number.format(m.previous)}</small>}
        </button>
      ))}
    </div>
  );
}
function useOverviewPeriod(
  anchor: Date,
  unit: "week" | "month",
  offset: number,
  weekStart: WeekStart,
  picked: string,
) {
  const start =
    unit === "week"
      ? offsetDay(startOfWeek(anchor, weekStart), 7 * offset)
      : new Date(anchor.getFullYear(), anchor.getMonth() + offset, 1);
  const end =
    unit === "week" ? offsetDay(start, 7) : new Date(start.getFullYear(), start.getMonth() + 1, 1);
  const days: string[] = [];
  for (let day = start; day < end; day = offsetDay(day, 1)) days.push(dayKey(day));
  const from = days[0],
    to = dayKey(end),
    prior = dayKey(offsetDay(start, -days.length));
  const stats = useQuery({
    queryKey: ["planner", "overview", from, to],
    queryFn: async () =>
      (await api.GET("/api/planning/overview", { params: { query: { from, to } } })).data!,
  });
  const health = useQuery({
    queryKey: ["planner", "recovery", prior, to],
    queryFn: async () =>
      (
        await api.GET("/api/connections/google-health/recovery", {
          params: { query: { from: prior, to } },
        })
      ).data ?? [],
  });
  const goals = useQuery({
    queryKey: ["planner", "overview-goals", from, to],
    queryFn: async () =>
      (await api.GET("/api/goals/history", { params: { query: { from, to } } })).data ?? [],
  });
  const cards = [...(stats.data?.cards ?? []), ...healthCards(health.data ?? [], from)];
  const planner = cards.filter((m) => m.group === "Planner"),
    recorded = cards.filter((m) => m.sources.length),
    plugins = cards.filter((m) => m.group !== "Planner");
  const chosen =
    cards.find((m) => m.id === picked) ??
    recorded.find((m) => m.group !== "Planner") ??
    recorded[0];
  return { days, start, end, from, stats, health, goals, planner, chosen, plugins };
}
export function OverviewPage({
  update, busy, openDay,
  date,
  weekStart,
  inspect,
}: {
  date: Date;
  weekStart: WeekStart;
  update: Mutate["updateTask"];
  busy: boolean;
  openDay: () => void;
  inspect: (id: string) => void;
}) {
  const propKey = dayKey(date);
  const [unit, setUnit] = useState<"week" | "month">("week"),
    [nav, setNav] = useState<{ propKey: string; offset: number; useToday: boolean }>({
      propKey,
      offset: 0,
      useToday: false,
    }),
    [picked, setPicked] = useState("");
  const activeNav = nav.propKey === propKey ? nav : { propKey, offset: 0, useToday: false };
  const anchor = activeNav.useToday ? new Date() : date;
  const offset = activeNav.offset;
  const { days, from, start, end, stats, health, goals, planner, chosen, plugins } =
    useOverviewPeriod(anchor, unit, offset, weekStart, picked);
  const range = rangeFormatter.formatRange(start, offsetDay(end, -1));
  return (
    <main className="notebook-main" tabIndex={-1}>
      <div className="overview-page">
      <header className="overview-heading">
        <h1>Overview</h1>
        <span>{new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</span>
      </header>
      <DailyPriorities inspect={inspect} update={update} busy={busy} openDay={openDay}/>
      <div className="overview-top">
        <div>
          <h2>Activity</h2>
          <div className="overview-period">
            <CalendarDays size={15} />
            <span>{range}</span>
          </div>
        </div>
        <div className="overview-period-controls">
          <div className="overview-switch" role="group" aria-label="Period length">
            {(["week", "month"] as const).map((p) => (
              <button
                key={p}
                aria-pressed={p === unit}
                onClick={() => {
                  setUnit(p);
                  setNav({ propKey, offset: 0, useToday: activeNav.useToday });
                }}
              >
                {p === "week" ? "Week" : "Month"}
              </button>
            ))}
          </div>
          <button
            aria-label={"Previous " + unit}
            onClick={() => setNav({ propKey, offset: offset - 1, useToday: activeNav.useToday })}
          >
            <ChevronLeft size={16} />
          </button>
          <button onClick={() => setNav({ propKey, offset: 0, useToday: true })}>Today</button>
          <button
            aria-label={"Next " + unit}
            onClick={() => setNav({ propKey, offset: offset + 1, useToday: activeNav.useToday })}
          >
            <ChevronRight size={16} />
          </button>
        </div>
      </div>
      {stats.isPending && <p role="status">Loading your overview…</p>}
      {stats.error && <p role="alert">{stats.error.message}</p>}
      {health.error && <p role="alert">{health.error.message}</p>}
      {goals.error && <p role="alert">{goals.error.message}</p>}
      {stats.data?.activity && <AreaBreakdown report={stats.data.activity} inspect={inspect}/>}
      {!!planner.length && <PlannerTotals cards={planner} chosen={chosen?.id} select={setPicked} />}
      {stats.data && (
        <div className="overview-body">
          <div>
            {chosen ? (
              <MetricTrend key={chosen.id + from} metric={chosen} days={days} inspect={inspect} />
            ) : (
              <section className="overview-empty">
                <h2>No activity recorded this {unit}</h2>
                <a href={"/app/week?date=" + from}>
                  Open notebook <ArrowUpRight size={15} />
                </a>
              </section>
            )}
            {!!goals.data?.length && (
              <section className="overview-goals">
                <h2>Daily goals</h2>
                {goals.data.map((g) => (
                  <div key={g.goal.id}>
                    <strong>{g.goal.label}</strong>
                    <span>
                      {g.counts.met} met · {g.counts.missed} missed · {g.counts.unknown} unknown
                    </span>
                  </div>
                ))}
              </section>
            )}
          </div>
          <MetricLibrary plugins={plugins} picked={chosen?.id} from={from} choose={setPicked} />
        </div>
      )}
      </div>
    </main>
  );
}
