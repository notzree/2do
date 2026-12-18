import { dayKey, offsetDay } from "./calendar.ts";
import { localDay } from "./week-window.ts";

// The date index can move independently of loaded notebook pages. Keep enough
// runway for touch momentum while bounding its DOM to seven weeks of labels.
export const labelCount = 49;
const buffer = 7;
export const middle = 21;

export function contentsDates(pivot: string) {
  const center = localDay(pivot);
  const dates: string[] = [];
  for (let i = -middle; i < labelCount - middle; i++) {
    const day = offsetDay(center, i);
    if (day.getFullYear() >= 1000 && day.getFullYear() < 10000) dates.push(dayKey(day));
  }
  return dates;
}

export function dateScroll(dates: string[], top: number, height: number, row: number) {
  if (!row || !height || !dates.length) return;
  const first = Math.max(0, Math.min(dates.length - 1, Math.floor(top / row)));
  const visible = Math.ceil(height / row);
  const reading = dates[Math.min(dates.length - 1, first + Math.floor(visible / 2))];
  const earlier = first < buffer && dates[0] > "1000-01-01";
  const later = first + visible > dates.length - buffer && dates[dates.length - 1] < "9999-12-31";
  // Anchor the exact top row and fraction of a row, even on a trackpad.
  const rotate =
    earlier || later ? { pivot: dates[first], fraction: top / row - first } : undefined;
  return { reading, rotate };
}
