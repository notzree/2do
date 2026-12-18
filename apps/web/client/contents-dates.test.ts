import { expect, it } from "vite-plus/test";
import { contentsDates, dateScroll, labelCount, middle } from "./contents-dates.ts";
import { dayKey, offsetDay } from "./calendar.ts";
import { localDay } from "./week-window.ts";

it("browses dates in either direction without accumulating more labels or skipping local days", () => {
  for (const step of [1, -1]) {
    let labels = contentsDates("2026-12-31");
    expect(labels[middle]).toBe("2026-12-31");
    for (let i = 0; i < 100; i++) {
      const top = step > 0 ? 34 : 4;
      const { rotate } = dateScroll(labels, (top + 0.375) * 32, 320, 32)!;
      expect(rotate?.fraction).toBe(0.375);
      const next = contentsDates(rotate!.pivot);
      expect(next).toHaveLength(labelCount);
      expect(next.slice(middle, middle + 10)).toEqual(labels.slice(top, top + 10));
      expect(next[middle + 1]).toBe(dayKey(offsetDay(localDay(next[middle]), 1)));
      labels = next;
    }
  }
});
it("crosses months and leap years and does not shift in the middle of the index", () => {
  const dates = contentsDates("2028-02-29");
  expect(dates.slice(middle - 1, middle + 2)).toEqual(["2028-02-28", "2028-02-29", "2028-03-01"]);
  expect(dateScroll(dates, (middle - 4) * 34, 340, 34)).toEqual({
    reading: "2028-03-01",
    rotate: undefined,
  });
  expect(dateScroll(dates, 0, 0, 0)).toBeUndefined();
  expect(contentsDates("1000-01-02")[0]).toBe("1000-01-01");
  expect(contentsDates("9999-12-29").at(-1)).toBe("9999-12-31");
});
