import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { RecoveryRange, RecoverySummary } from "./recovery.tsx";

it("shows a measured recovery comparison and omits days without readings", () => {
  const cache = new QueryClient();
  const key = ["planner", "recovery", "2026-11-22", "2026-11-29"];
  cache.setQueryData(key, [
    {
      day: "2026-11-28",
      readings: [
        { metric: "hrv", value: 89, median: 70, samples: 20, synced: 1000 },
        { metric: "sleep", value: 444, median: null, samples: 2, synced: 1000 },
        { metric: "restingHr", value: 62, median: 58, samples: 7, synced: 1000 },
      ],
    },
  ]);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={cache}>
      <RecoveryRange from={key[2]} to={key[3]}>
        <RecoverySummary day="2026-11-28" />
        <RecoverySummary day="2026-11-27" />
      </RecoveryRange>
    </QueryClientProvider>,
  );
  const stats = html.slice(0, html.indexOf("<details"));
  expect(stats).toContain("7h 24");
  expect(stats).toContain(">62</strong>");
  expect(stats).toContain("Usual 58 bpm");
  expect(stats).toContain(">89</strong>");
  expect(stats).toContain("Usual 70 ms");
  expect(stats).toContain("Building baseline");
  expect(html).toContain("7/28 days");
  expect(html).not.toContain("Fitbit health stats for 2026-11-27");
});
