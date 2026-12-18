import type { z } from "zod";
import type { GoalDatabase } from "../db/goals.ts";
import type { PlannerDatabase } from "../interfaces/database.ts";
import {
  goalProgress,
  validateGoalConfig,
  type GoalRecord,
  type PlannerGoal,
  type newPlannerGoal,
  type editPlannerGoal,
} from "../interfaces/goals.ts";
import { PluginReports } from "./plugin-reports.ts";
import { nextReportDay, reportingDay } from "../interfaces/plugin-reports.ts";
import { PlannerError } from "./planner.ts";
import type { TaskPlugins } from "./task-plugins.ts";

export class PlannerGoals {
  constructor(
    private readonly db: GoalDatabase,
    private readonly tasks: Pick<PlannerDatabase, "task">,
    private readonly plugins: TaskPlugins,
    private readonly classification?: import("./goal-classification.ts").GoalClassification,
  ) {}
  private validate(subtype: GoalRecord["subtype"]) {
    if (!subtype) return;
    const type = this.plugins.enabledGoalType(subtype.typeId);
    if (!type || type.version !== subtype.version)
      throw new PlannerError(409, "Enable a compatible plugin to use this goal type.");
    validateGoalConfig(type, subtype.data);
    type.validate?.(subtype.data);
  }
  progress(id: string, day: string) {
    const row = this.db.row(id);
    if (!row) throw new PlannerError(404, "Goal not found.");
    return this.ruleProgress(id, row.document, day);
  }
  private ruleProgress(id: string, document: GoalRecord, day: string, results = document.measurement ? this.db.results(id) : []): PlannerGoal["progress"] {
    if (document.measurement) {
      const {comparison, samples, target, unit} = document.measurement;
      const entries = results.filter(r => r.day <= day);
      const count = entries.filter(r => comparison === "atLeast" ? r.value >= target : r.value <= target).length;
      const threshold = comparison === "atLeast" ? "≥" : "≤";
      return {label: `${count}/${samples} results ${threshold} ${target} ${unit}`, satisfied: count >= samples};
    }
    const sub = document.subtype;
    const def = sub && this.plugins.enabledGoalType(sub.typeId);
    let progress: PlannerGoal["progress"] = null;
    if (document.dailyMetric && !sub) {
      const reports = new PluginReports(this.plugins.db.reports, this.plugins);
      const saved = this.plugins.db.reports.goal(id);
      if (
        saved &&
        reports
          .metrics()
          .some(
            (m) => m.id === saved.document.metric.id && m.version === saved.document.metric.version,
          )
      ) {
        const today = reports.history(id, { from: day, to: nextReportDay(day) }).days[0];
        if (today) {
          const t = today.target;
          const target =
            t.comparator === "between"
              ? t.min + "–" + t.max
              : (t.comparator === "atLeast" ? "≥ " : "≤ ") + t.value;
          progress = {
            satisfied: today.outcome === "met",
            period: "day",
            label:
              (today.value === null
                ? "No data logged"
                : today.value + " " + saved.document.metric.unit + " logged") +
              " · Daily target " +
              target +
              " " +
              saved.document.metric.unit,
          };
        }
      }
    }
    if (sub && def && def.version === sub.version) {
      const today = day;
      const metrics = this.plugins
        .installations()
        .filter((p) => p.enabled)
        .flatMap((p) => p.metrics ?? [])
        .filter((m) => def.metrics.includes(m.id));
      progress = goalProgress.parse(
        def.evaluate(sub.data, this.db.observations(metrics, def.period(sub.data, today)), today),
      );
    }
    return progress;
  }
  private view(row: NonNullable<ReturnType<GoalDatabase["row"]>>): PlannerGoal {
    const { id, revision, document } = row;
    const links = this.db.links(id);
    const results = document.measurement ? this.db.results(id) : [];
    const progress = this.ruleProgress(id, document, reportingDay(document.timeZone), results);
    return {
      ...document,
      ...(row.job?.due != null && {classificationResumeAt: this.plugins.db.captureResumeAt()}),
      ...(row.job && {classification: row.job.due === null ? "failed" as const : "pending" as const}),
      id,
      revision,
      links,
      ...(document.measurement && {results}),
      progress,
      checkIns: this.db.checkIns(id),
      achieved:
        document.manualAchievement ||
        links.some((l) => l.role === "satisfies" && l.completed) ||
        (!!progress?.satisfied && !progress.period),
    };
  }
  support(goalId: string, taskId: string) {
    const goal = this.db.row(goalId);
    if (!goal) throw new PlannerError(404, "Goal not found.");
    if (this.tasks.task(taskId)?.kind !== "task") throw new PlannerError(409, "Choose a task to support this goal.");
    this.db.link(goalId, taskId, "contributes");
    const revision = this.db.update(goalId, goal.document);
    this.classification?.preservePending(goalId, revision);
  }
  get(id: string) {
    const row = this.db.row(id);
    if (!row) throw new PlannerError(404, "Goal not found.");
    return this.view(row);
  }
  list() {
    return this.db.rows().map((row) => this.view(row));
  }
  create(input: z.infer<typeof newPlannerGoal>, referenceDate?: string) {
    return this.db.transaction(() => {
      const existing = this.db.row(input.id);
      const creation = JSON.stringify(input);
      if (existing) {
        if (existing.creation !== creation)
          throw new PlannerError(409, "This goal ID is already in use.");
        return this.view(existing);
      }
      if (input.measurement && input.subtype) throw new PlannerError(409, "Choose one progress rule.");
      this.validate(input.subtype ?? null);
      this.db.insert(input.id, creation, {
        title: input.title,
        targetDate: input.targetDate ?? null,
        nextCheckIn: input.nextCheckIn ?? null,
        timeZone: this.plugins.db.reports.timeZone(),
        subtype: input.subtype ?? null,
        ...(input.subtype && {subtypeSource: "manual" as const}),
        manualAchievement: false,
        dailyMetric: null,
        ...(input.measurement && {measurement: input.measurement}),
      });
      if (input.supportsTaskId) this.support(input.id, input.supportsTaskId);
      const row = this.db.row(input.id)!;
      this.classification?.enqueue(row.id, row.revision, row.document, input.targetDate === undefined, input.nextCheckIn === undefined, referenceDate, input.rawInput);
      return this.view(this.db.row(input.id)!);
    });
  }
  edit(id: string, { revision, change }: z.infer<typeof editPlannerGoal>) {
    return this.db.transaction(() => {
      const row = this.db.row(id);
      if (!row) throw new PlannerError(404, "Goal not found.");
      if (row.revision !== revision)
        throw new PlannerError(409, "Goal changed. Reload before editing.");
      const doc = { ...row.document };
      const rename = change.action === "edit" && change.title !== doc.title;
      switch (change.action) {
        case "retry-classification":
          if (!this.classification || !this.plugins.db.retryGoal(id)) throw new PlannerError(409, "No failed goal classification to retry.");
          return this.view(this.db.row(id)!);
        case "edit":
          if (doc.dailyMetric && change.title.length > 120)
            throw new PlannerError(409, "Daily target names can have up to 120 characters.");
          if (change.subtype !== undefined) {
            this.validate(change.subtype);
            doc.subtype = change.subtype;
            doc.subtypeSource = "manual";
          }
          if (change.measurement !== undefined) {
            if (doc.measurement?.unit !== change.measurement?.unit && this.db.results(id).length)
              throw new PlannerError(409, "Remove recorded results before changing their unit.");
            doc.measurement = change.measurement;
          }
          if (rename && change.subtype === undefined && doc.subtypeSource === "automatic") {
            doc.subtype = null;
            delete doc.subtypeSource;
          }
          doc.title = change.title;
          doc.targetDate = change.targetDate;
          doc.nextCheckIn = change.nextCheckIn;
          break;
        case "achievement":
          doc.manualAchievement = change.achieved;
          break;
        case "record": {
          if (!doc.measurement) throw new PlannerError(409, "Choose a measured target before recording results.");
          const {entry} = change;
          if (entry.taskId && (entry.id !== entry.taskId || !this.db.links(id).some(l => l.taskId === entry.taskId)))
            throw new PlannerError(409, "Use a linked task and its ID for this result.");
          this.db.record(id, entry);
          break;
        }
        case "remove-result":
          this.db.removeResult(id, change.id);
          break;
        case "check-in":
          this.db.checkIn(id, change.note);
          doc.nextCheckIn = change.nextCheckIn;
          break;
        case "subtype":
          this.validate(change.subtype);
          doc.subtype = change.subtype;
          doc.subtypeSource = "manual";
          break;
        case "link": {
          const task = this.tasks.task(change.taskId);
          if (!task) throw new PlannerError(404, "Task not found.");
          if (change.role && task.kind !== "task") throw new PlannerError(409, "Choose a task to link.");
          this.db.link(id, task.id, change.role);
          break;
        }
      }
      if (doc.measurement && (doc.dailyMetric || doc.subtype)) throw new PlannerError(409, "Choose one progress rule.");
      this.db.update(id, doc);
      const saved = this.db.row(id)!;
      if (rename) this.classification?.enqueue(id, saved.revision, doc, false, false);
      else this.classification?.preservePending(id, saved.revision, change);
      return this.view(this.db.row(id)!);
    });
  }
}
