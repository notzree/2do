import { useState } from "react";
import { Hash } from "lucide-react";
import type { AreaReport } from "@2do/api/planning";
import { tagKey } from "@2do/api/plan";

export function AreaBreakdown({
  report,
  inspect,
}: {
  report: AreaReport;
  inspect: (id: string) => void;
}) {
  const [selection, select] = useState("");
  const chosen = report.areas.find((area) => area.label === selection) ?? report.areas[0];
  if (!chosen) return null;
  const entries = report.records.filter((item) =>
    item.tags.some((tag) => tagKey(tag) === tagKey(chosen.label)),
  );
  const { comparison, completed, cancelled, skipped, planned, events, minutes, logged } = chosen;
  const counts = [
    completed && completed + " completed",
    planned && planned + " planned",
    cancelled && cancelled + " cancelled",
    events && events + (events === 1 ? " event" : " events"),
    minutes !== null &&
      minutes + " min logged across " + logged + (logged === 1 ? " session" : " sessions"),
  ].filter(Boolean);
  return (
    <section className="area-breakdown" aria-label="Activity by tag">
      <div className="area-labels" role="group" aria-label="Choose a tag">
        {report.areas.map(({ label }) => (
          <button
            key={label}
            type="button"
            onClick={() => select(label)}
            aria-pressed={label === chosen.label}
          >
            <Hash size={13} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      <div key={chosen.label}>
        <p>{counts.join(" · ")}</p>
        {skipped >= 2 && (
          <p className="area-comparison">
            You skipped {skipped} scheduled {chosen.label} sessions this period.
          </p>
        )}
        {comparison && (
          <p className="area-comparison">
            {chosen.label} sessions averaged {comparison.average} min
            {comparison.percent !== 0
              ? ", " +
                Math.abs(comparison.percent) +
                "% " +
                (comparison.percent < 0 ? "shorter" : "longer") +
                " than"
              : ", about the same as"}{" "}
            other {comparison.peer} sessions ({comparison.otherAverage} min).{" "}
            <small>
              {comparison.samples} vs {comparison.otherSamples} logged sessions.
            </small>
          </p>
        )}
        <details className="overview-sources">
          <summary>
            {entries.length} {chosen.label} {entries.length === 1 ? "item" : "items"}
          </summary>
          <ul>
            {entries.map((item) => (
              <li key={item.id}>
                <time dateTime={item.day}>
                  {new Date(item.day + "T12:00:00").toLocaleDateString([], {
                    month: "short",
                    day: "numeric",
                  })}
                </time>
                <button type="button" onClick={() => inspect(item.id)}>
                  {item.title}
                </button>
                <small>
                  {item.kind === "event" ? "Event" : item.status}
                  {item.minutes !== null && " · " + Math.round(item.minutes) + " min"}
                </small>
              </li>
            ))}
          </ul>
        </details>
      </div>
    </section>
  );
}
