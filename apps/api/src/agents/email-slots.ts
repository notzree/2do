import { Temporal } from "@js-temporal/polyfill";
import type { Task } from "../interfaces/plan.ts";

export interface OpenMeetingSlot {
  start: string;
  end: string;
  label: string;
}

/** Derive conservative earliest/latest hour bounds and weekday blocks from saved schedule preferences. */
export function parseScheduleConstraints(schedulePrefs: readonly string[]) {
  let minHour = 9;
  let maxHour = 17;
  let blockFridayAfternoon = false;

  for (const raw of schedulePrefs) {
    const text = raw.toLowerCase();
    const beforeMatch = /no meetings? before\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text);
    if (beforeMatch) {
      let h = Number(beforeMatch[1]);
      if (beforeMatch[3] === "pm" && h < 12) h += 12;
      if (beforeMatch[3] === "am" && h === 12) h = 0;
      if (h >= 6 && h <= 16) minHour = Math.max(minHour, h);
    }
    const afterMatch = /no meetings? after\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text);
    if (afterMatch) {
      let h = Number(afterMatch[1]);
      if (afterMatch[3] === "pm" && h < 12) h += 12;
      if (afterMatch[3] === "am" && h === 12) h = 0;
      if (h >= 12 && h <= 22) maxHour = Math.min(maxHour, h);
    }
    if (
      /protect friday afternoons?/i.test(text) ||
      /no (?:meetings?|calls?) (?:on )?friday afternoons?/i.test(text)
    ) {
      blockFridayAfternoon = true;
    }
  }
  return { minHour, maxHour: Math.max(minHour + 1, maxHour), blockFridayAfternoon };
}

/** Find up to `limit` free slots over the next 5 business days respecting busy fixed events and schedule prefs. */
export function findOpenMeetingSlots(
  sql: SqlStorage,
  receivedAt: number,
  timeZone: string,
  schedulePrefs: readonly string[],
  durationMinutes = 30,
  limit = 3,
): OpenMeetingSlot[] {
  const { minHour, maxHour, blockFridayAfternoon } = parseScheduleConstraints(schedulePrefs);
  const startZdt = Temporal.Instant.fromEpochMilliseconds(receivedAt).toZonedDateTimeISO(timeZone);
  const firstDay = startZdt.toPlainDate().add({ days: 1 });
  const horizonEnd = firstDay.add({ days: 8 }).toZonedDateTime({ timeZone, plainTime: "23:59" });

  const busy = sql
    .exec<{ document: string }>(
      `SELECT document FROM task
       WHERE json_extract(document, '$.status') = 'planned'
         AND json_extract(document, '$.kind') = 'event'
         AND json_extract(document, '$.schedule.type') = 'fixed'
         AND coalesce(json_extract(document, '$.meeting.busy'), 1) != 0
         AND julianday(json_extract(document, '$.schedule.end')) > julianday(?)
         AND julianday(json_extract(document, '$.schedule.start')) < julianday(?)`,
      startZdt.toInstant().toString(),
      horizonEnd.toInstant().toString(),
    )
    .toArray()
    .flatMap(({ document }) => {
      const task = JSON.parse(document) as Task;
      if (task.schedule?.type !== "fixed") return [];
      const s = Date.parse(task.schedule.start);
      const e = Date.parse(task.schedule.end);
      return Number.isFinite(s) && Number.isFinite(e) && e > s ? [{ start: s, end: e }] : [];
    });

  const dayFmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const timeFmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  });

  const slots: OpenMeetingSlot[] = [];
  const durationMs = durationMinutes * 60_000;

  for (let offset = 0; offset < 7 && slots.length < limit; offset++) {
    const date = firstDay.add({ days: offset });
    // Skip weekends (Saturday=6, Sunday=7).
    if (date.dayOfWeek >= 6) continue;
    const dayMaxHour = blockFridayAfternoon && date.dayOfWeek === 5 ? Math.min(maxHour, 12) : maxHour;
    for (let hour = minHour; hour < dayMaxHour && slots.length < limit; hour++) {
      const candidateStart = date.toZonedDateTime({
        timeZone,
        plainTime: `${String(hour).padStart(2, "0")}:00`,
      });
      const startMs = candidateStart.epochMilliseconds;
      const endMs = startMs + durationMs;
      const overlaps = busy.some((b) => b.start < endMs && b.end > startMs);
      if (overlaps) continue;
      const startIso = candidateStart.toString({ timeZoneName: "never" });
      const endIso = Temporal.Instant.fromEpochMilliseconds(endMs)
        .toZonedDateTimeISO(timeZone)
        .toString({ timeZoneName: "never" });
      slots.push({
        start: startIso,
        end: endIso,
        label: `${dayFmt.format(new Date(startMs))}, ${timeFmt.format(new Date(startMs))}–${timeFmt.format(new Date(endMs))} (${timeZone})`,
      });
      // Spread suggestions across distinct days when possible.
      break;
    }
  }
  return slots;
}
