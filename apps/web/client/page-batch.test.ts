import { QueryClient } from "@tanstack/react-query";
import { emptyPage, plannerScopeHeader } from "@2do/api/notebook";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { api, pageQuery } from "./query.ts";

const client = new QueryClient({
  defaultOptions: { queries: { staleTime: 15_000, retry: false } },
});
afterEach(() => {
  client.clear();
  vi.restoreAllMocks();
});
const dates = Array.from({ length: 14 }, (_, i) => "2030-03-" + String(i + 1).padStart(2, "0"));
const rows = (dates: string[]) =>
  dates.map((date, i) => ({ date, page: { ...emptyPage(), revision: i + 1 } }));
const receipt = (batch: string[]) => ({
  data: rows(batch),
  response: new Response(null, { headers: { [plannerScopeHeader]: "alice" } }),
});
const fetchPages = (dates: string[]) =>
  Promise.all(dates.map((date) => client.fetchQuery(pageQuery(date))));

it("turns fourteen simultaneous day reads into two bounded calls and reuses cached pages", async () => {
  const get = vi
    .spyOn(api, "GET")
    .mockResolvedValueOnce(receipt(dates.slice(0, 7)))
    .mockResolvedValueOnce(receipt(dates.slice(7)));
  const pages = await fetchPages(dates);
  expect(get).toHaveBeenCalledTimes(2);
  expect(get.mock.calls[0]).toMatchObject([
    "/api/days",
    { params: { query: { dates: dates.slice(0, 7).join(",") } } },
  ]);
  expect(pages.map((p) => p.revision)).toEqual([1, 2, 3, 4, 5, 6, 7, 1, 2, 3, 4, 5, 6, 7]);
  expect(pages.every((p) => p.plannerScope === "alice")).toBe(true);
  await fetchPages(dates.slice(4, 11));
  expect(get).toHaveBeenCalledTimes(2);
});

it("accepts a sparse batch without replacing a fresher page committed during the request", async () => {
  const subset = [dates[0], dates[3], dates[5]];
  const deferred = Promise.withResolvers<ReturnType<typeof receipt>>();
  const get = vi.spyOn(api, "GET").mockReturnValueOnce(deferred.promise);
  const result = fetchPages(subset);
  await Promise.resolve();
  expect(get).toHaveBeenCalledTimes(1);
  client.setQueryData(pageQuery(dates[3]).queryKey, {
    ...emptyPage(),
    revision: 12,
    plannerScope: "alice",
  });
  deferred.resolve(receipt(subset));
  expect((await result).map((page) => page.revision)).toEqual([1, 12, 3]);
});

it("cancelling one query preserves the other siblings and aborts only when none remain", async () => {
  const deferred = Promise.withResolvers<ReturnType<typeof receipt>>();
  const get = vi.spyOn(api, "GET").mockReturnValueOnce(deferred.promise);
  const promises = dates
    .slice(0, 3)
    .map((date) => client.fetchQuery(pageQuery(date)).catch(() => null));
  await Promise.resolve();
  const { signal } = get.mock.calls[0][1] as { signal: AbortSignal };
  await client.cancelQueries({ queryKey: pageQuery(dates[1]).queryKey });
  expect(signal?.aborted).toBe(false);
  await client.cancelQueries({ queryKey: ["planner", "day"] });
  expect(signal?.aborted).toBe(true);
  expect(await Promise.all(promises)).toEqual([null, null, null]);
  deferred.resolve(receipt(dates.slice(0, 3)));
});

it("rejects mismatched dates and leaves drafts uncached when a batch is malformed", async () => {
  vi.spyOn(api, "GET").mockResolvedValueOnce(receipt([dates[1], dates[0]]));
  await expect(fetchPages(dates.slice(0, 2))).rejects.toThrow("different days");
  expect(client.getQueryData(pageQuery(dates[0]).queryKey)).toBeUndefined();
});

it("keeps focused day reloads on the single-day route", async () => {
  const get = vi
    .spyOn(api, "GET")
    .mockResolvedValueOnce({ data: emptyPage(), response: new Response() });
  await fetchPages([dates[0]]);
  expect(get.mock.calls[0]).toMatchObject([
    "/api/days/{date}",
    { params: { path: { date: dates[0] } } },
  ]);
});
