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
  expect(html).toContain("7h 24m sleep · Resting HR 4 bpm above usual");
  expect(html).toContain("7 of 28 prior days");
  expect(html).not.toContain("Recovery for 2026-11-27");
});
