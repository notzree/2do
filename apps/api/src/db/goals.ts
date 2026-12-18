import { reportObservations } from "./fitness-import.ts";
import { and, asc, eq, gte, inArray, lt, or } from "drizzle-orm";
import type { PlannerStore } from "./planner.ts";
import {
  jobs,
  goalCheckIns,
  goalLinks,
  goalResults,
  plannerGoals,
  reportGoals,
  tasks,
} from "./schema.ts";
import type { GoalRecord, PlannerGoal } from "../interfaces/goals.ts";
import type { MetricDefinition } from "../interfaces/plugin-reports.ts";

export class GoalDatabase {
  constructor(private readonly store: PlannerStore) {}
  transaction<T>(write: () => T) {
    return this.store.transaction(write);
  }
  private goalsWithJob() {
    return this.store.select({id: plannerGoals.id, creation: plannerGoals.creation, revision: plannerGoals.revision,
      document: plannerGoals.document, job: {id: jobs.goalId, due: jobs.due}})
      .from(plannerGoals).leftJoin(jobs, eq(jobs.goalId, plannerGoals.id));
  }
  rows() {
    return this.goalsWithJob().orderBy(plannerGoals.id).all();
  }
  row(id: string) {
    return this.goalsWithJob().where(eq(plannerGoals.id, id)).get();
  }
  insert(id: string, creation: string, document: GoalRecord) {
    this.store
      .insert(plannerGoals)
      .values({ id, creation, document, revision: crypto.randomUUID() })
      .run();
  }
  update(id: string, document: GoalRecord) {
    const revision = crypto.randomUUID();
    this.store
      .update(plannerGoals)
      .set({ document, revision })
      .where(eq(plannerGoals.id, id))
      .run();
    if (document.dailyMetric) {
      const metric = this.store.select().from(reportGoals).where(eq(reportGoals.id, id)).get();
      if (metric && metric.document.label !== document.title)
        this.store
          .update(reportGoals)
          .set({
            document: { ...metric.document, label: document.title, revision: crypto.randomUUID() },
          })
          .where(eq(reportGoals.id, id))
          .run();
    }
    return revision;
  }
  contributions(taskId: string) {
    return this.store.select({ id: goalLinks.goalId }).from(goalLinks)
      .where(and(eq(goalLinks.taskId, taskId), eq(goalLinks.role, "contributes")))
      .all().map(row => row.id);
  }
  links(id: string) {
    return this.store
      .select({ task: tasks.document, role: goalLinks.role })
      .from(goalLinks)
      .innerJoin(tasks, eq(tasks.id, goalLinks.taskId))
      .where(eq(goalLinks.goalId, id))
      .orderBy(tasks.id)
      .all()
      .map(({ task, role }) => ({
        taskId: task.id,
        title: task.title,
        status: task.status,
        completed: task.completed,
        role,
      }));
  }
  link(goalId: string, taskId: string, role: "contributes" | "satisfies" | null) {
    if (role === null)
      this.store
        .delete(goalLinks)
        .where(and(eq(goalLinks.goalId, goalId), eq(goalLinks.taskId, taskId)))
        .run();
    else
      this.store
        .insert(goalLinks)
        .values({ goalId, taskId, role })
        .onConflictDoUpdate({ target: [goalLinks.goalId, goalLinks.taskId], set: { role } })
        .run();
  }
  results(goalId: string) {
    const {id, day, value, taskId} = goalResults;
    return this.store.select({id, day, value, taskId}).from(goalResults)
      .where(eq(goalResults.goalId, goalId)).orderBy(day, id).all();
  }
  record(goalId: string, entry: NonNullable<PlannerGoal["results"]>[number]) {
    this.store.insert(goalResults).values({goalId, ...entry})
      .onConflictDoUpdate({target: [goalResults.goalId, goalResults.id], set: entry}).run();
  }
  removeResult(goalId: string, id: string) {
    this.store.delete(goalResults).where(and(eq(goalResults.goalId, goalId), eq(goalResults.id, id))).run();
  }
  checkIns(id: string) {
    return this.store
      .select({ at: goalCheckIns.at, note: goalCheckIns.note })
      .from(goalCheckIns)
      .where(eq(goalCheckIns.goalId, id))
      .orderBy(asc(goalCheckIns.id))
      .all();
  }
  checkIn(goalId: string, note: string) {
    this.store.insert(goalCheckIns).values({ goalId, note, at: new Date().toISOString() }).run();
  }
  observations(metrics: MetricDefinition[], period?: { from: string; to: string }) {
    const o = reportObservations(this.store);
    if (!metrics.length) return [];
    return this.store
      .select({
        taskId: o.taskId,
        sourceKey: o.sourceKey,
        day: o.day,
        metricId: o.metricId,
        value: o.value,
      })
      .from(o)
      .where(
        and(
          or(...metrics.map((m) => and(eq(o.metricId, m.id), eq(o.metricVersion, m.version)))),
          period && gte(o.day, period.from),
          period && lt(o.day, period.to),
        ),
      )
      .all();
  }
}
