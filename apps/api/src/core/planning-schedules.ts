import { createHash } from "node:crypto";
import type { PlanRequest, ScheduleProposal } from "../interfaces/planning.ts";
import { PlannerError } from "./planner-error.ts";
import type { Recurrences } from "./recurrences.ts";
import type { Planner } from "./planner.ts";
import { proposeSchedule } from "./schedule-allocation.ts";
import { Temporal } from "@js-temporal/polyfill";
import { scheduleDay, shiftSchedule } from "./task-days.ts";
import type { assignDay } from "../interfaces/planning.ts";
import type { z } from "zod";
export class PlanningSchedules {
  constructor(
    private planner: Planner,
    private kv: DurableObjectStorage["kv"],
    private repeats: Recurrences,
  ) {}
  assign({ date, timeZone, items }: z.infer<typeof assignDay>) {
    const entries = items.map(({ id, revision }) => {
      const task = this.planner.get(id);
      if (task.kind !== "task" || task.status === "cancelled" || task.revision !== revision)
        throw new PlannerError(409, "A selected task changed. Review your selection.");
      return task;
    });
    for (const task of entries) {
      const previous =
        scheduleDay(task.schedule, timeZone) ??
        task.currentDay ??
        (task.workSessions?.[0] && scheduleDay(task.workSessions[0], timeZone)) ??
        date;
      const delta = Temporal.PlainDate.from(previous).until(date).days;
      const sessions = task.workSessions?.map((s) => {
        const target = Temporal.PlainDate.from(scheduleDay(s, timeZone)!)
          .add({ days: delta })
          .toString();
        const span = shiftSchedule(s, target, timeZone);
        return span.type === "fixed" ? { ...span, pinned: s.pinned } : s;
      });
      this.planner.update(
        task.id,
        {
          revision: task.revision,
          schedule: shiftSchedule(task.schedule, date, timeZone),
          ...(sessions && { workSessions: sessions }),
        },
        {},
        { timeZone },
      );
    }
    return { revision: this.planner.revision() };
  }
  propose(input: PlanRequest, now?: number) {
    this.repeats.ensureRange(
      input.date,
      Temporal.PlainDate.from(input.date).add({ days: input.days }).toString(),
    );
    return proposeSchedule(this.planner.plan(), input, now);
  }
  apply(preview: ScheduleProposal) {
    const now = Date.now(),
      asOf = Date.parse(preview.asOf);
    if (asOf > now + 1000 || now - asOf > 3600000 || this.planner.revision() !== preview.revision)
      throw new PlannerError(409, "The plan changed or expired. Preview it again.");
    const verified = this.propose(preview.request, asOf);
    if (JSON.stringify(verified.items) !== JSON.stringify(preview.items))
      throw new PlannerError(409, "The proposed sessions changed. Preview again.");
    for (const item of verified.items) {
      const task = this.planner.get(item.taskId);
      if (JSON.stringify(task.workSessions ?? []) !== JSON.stringify(item.sessions))
        this.planner.update(task.id, { revision: task.revision, workSessions: item.sessions });
    }
    const key = createHash("sha256")
      .update(
        JSON.stringify({ ...preview.request, taskIds: preview.request.taskIds?.slice().sort() }),
      )
      .digest("hex");
    this.kv.put("planning:watch:" + key, preview.request);
    this.kv.delete("planning:pending:" + key);
    return { revision: this.planner.revision() };
  }
  calendarChanged() {
    const plan = this.planner.plan();
    for (const [key, request] of this.kv.list<PlanRequest>({ prefix: "planning:watch:" })) {
      const pending = "planning:pending:" + key.slice("planning:watch:".length);
      const end = Temporal.PlainDate.from(request.date).add({ days: request.days });
      if (Temporal.PlainDate.compare(end, Temporal.Now.plainDateISO(request.timeZone)) <= 0) {
        this.kv.delete(key);
        this.kv.delete(pending);
        continue;
      }
      const next = proposeSchedule(plan, request);
      const changed = next.items.some(
        (item) =>
          item.reason?.startsWith("A pinned session") ||
          JSON.stringify(item.sessions) !==
            JSON.stringify(this.planner.get(item.taskId).workSessions ?? []),
      );
      if (changed) this.kv.put(pending, request);
      else this.kv.delete(pending);
    }
  }
  pending() {
    const requests = Array.from(
      this.kv.list<PlanRequest>({ prefix: "planning:pending:" }),
      ([, request]) => request,
    );
    const first = requests.sort((a, b) => a.date.localeCompare(b.date))[0];
    return first ? proposeSchedule(this.planner.plan(), first) : null;
  }
}
