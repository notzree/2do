import { inArray } from "drizzle-orm";
import type { PlannerStore } from "./planner.ts";
import { days } from "./schema.ts";

export function readNotebookPages(db: PlannerStore, dates: string[]) {
  const rows = db
    .select({ day: days.day, revision: days.revision, doc: days.document })
    .from(days)
    .where(inArray(days.day, dates))
    .all();
  return new Map(rows.map(({ day, ...page }) => [day, { ...page, version: 1 as const }]));
}
