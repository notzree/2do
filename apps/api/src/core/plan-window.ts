import { Temporal } from "@js-temporal/polyfill";
import type { PlanWindowStore } from "../db/plan-window.ts";
import type { CommitTaskWrite } from "../interfaces/database.ts";
import type { PlanWindow, PlanWindowQuery } from "../interfaces/planning.ts";
import { orderedPlan } from "./plan-order.ts";
import type { Planner } from "./planner.ts";
import type { Recurrences } from "./recurrences.ts";
import type { PlannerReminders } from "./reminders.ts";

export class PlannerWindows {
  constructor(
    private readonly store: PlanWindowStore,
    private readonly planner: Planner,
    private readonly series: Recurrences,
    private readonly reminders: Pick<PlannerReminders, "indicators">,
  ) {}

  async read(
    { from, to, timeZone }: PlanWindowQuery,
    commit: CommitTaskWrite,
  ): Promise<PlanWindow> {
    const instant = (day: string) =>
      Temporal.PlainDate.from(day).toZonedDateTime(timeZone).toInstant().toString();
    const start = instant(from);
    const end = instant(to);
    const project = () => {
      const { tasks, edges, backlogCount } = this.store.read(from, to, start, end);
      return {
        ...orderedPlan({ tasks, edges, revision: this.planner.revision() }),
        from,
        to,
        backlogCount,
        reminderIndicators: this.reminders.indicators(tasks),
      };
    };
    if (!this.store.hasSeries()) return project();
    return commit(() => {
      this.series.ensureRange(from, to);
      return project();
    });
  }
}
