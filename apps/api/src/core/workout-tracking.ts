import type { RecordedWorkout } from "../interfaces/connectors.ts";
import type { ConnectorSubscription } from "../interfaces/task-plugins.ts";
import type { PlannerDatabase } from "../interfaces/database.ts";
import type { Task } from "../interfaces/plan.ts";
import type { TaskPlugins } from "./task-plugins.ts";
import type { Planner } from "./planner.ts";
import type { AgentInbox } from "./agent-inbox.ts";
import { PlannerError } from "./planner-error.ts";

type Link = {
  workoutId: string;
  state: string;
  taskId: string | null;
  revision: number | null;
  subtypeRevision: string | null;
  question: string | null;
  choices: string;
  completedHere: number;
};
type Option = { id: string; revision: number; source: "manual" | "wearable" };
const separate = "Record separately",
  dismiss = "Dismiss";
export class WorkoutTracking {
  constructor(
    private readonly sql: SqlStorage,
    private readonly db: PlannerDatabase,
    private readonly planner: Planner,
    private readonly plugins: TaskPlugins,
    private readonly inbox: () => AgentInbox,
  ) {}
  private link(id: string) {
    return this.sql
      .exec<Link>("SELECT * FROM workout_task_link WHERE workoutId=?", id)
      .toArray()[0];
  }
  hasLink(id: string) {
    return !!this.link(id);
  }
  private candidates(row: RecordedWorkout, day: string, sub: ConnectorSubscription) {
    const description = sub.describe(row);
    const start = Date.parse(row.start),
      end = start + row.elapsedMinutes * 60000;
    const tasks = this.sql
      .exec<{
        id: string;
        document: string;
        data: string | null;
        manual: number;
        logActivity: string | null;
        logDay: string | null;
      }>(
        `SELECT t.id,t.document,s.document AS data,json_extract(w.document,'$.entry.activity') AS logActivity,json_extract(w.document,'$.entry.day') AS logDay, EXISTS(SELECT 1 FROM plugin_metric_observation m WHERE m.taskId=t.id AND m.typeId=?) AS manual
       FROM task t LEFT JOIN task_subtype s ON t.id=s.taskId AND s.typeId=? LEFT JOIN plugin_workflow w ON w.taskId=t.id AND w.typeId=s.typeId
       LEFT JOIN workout_task_link l ON l.taskId=t.id WHERE l.workoutId IS NULL AND (s.taskId IS NULL OR (s.document IS NOT NULL AND (s.classifiedTitle IS NULL OR s.classifiedTitle=json_extract(t.document,'$.title')))) AND
       (json_extract(w.document,'$.entry.day')=? OR json_extract(t.document,'$.currentDay')=? OR json_extract(t.document,'$.schedule.date')=? OR
       (julianday(json_extract(t.document,'$.schedule.start'))<julianday(?) AND julianday(json_extract(t.document,'$.schedule.end'))>julianday(?)))`,
        sub.subtypeId,
        sub.subtypeId,
        day,
        day,
        day,
        new Date(end).toISOString(),
        row.start,
      )
      .toArray();
    return tasks.flatMap((r) => {
      const task: Task = JSON.parse(r.document);
      if (task.kind !== "task" || task.status === "cancelled" || (!r.data && !description.matchesPlainTask?.(task.title)))
        return [];
      if (
        r.logDay !== day &&
        task.schedule &&
        task.schedule.type !== "day" &&
        !(Date.parse(task.schedule.start) < end && Date.parse(task.schedule.end) > start)
      )
        return [];
      const activity =
        r.logDay === day && r.logActivity ? r.logActivity : JSON.parse(r.data ?? "{}")?.activity;
      return description.matches(task.title, typeof activity === "string" ? activity : undefined)
        ? [{ task, manual: !!r.manual }]
        : [];
    });
  }
  private attach(
    row: RecordedWorkout,
    day: string,
    sub: ConnectorSubscription,
    target?: Task,
    source: "wearable" | "manual" = "wearable",
  ) {
    const info = sub.describe(row);
    const task = target
      ? target.completed
        ? target
        : this.planner.update(target.id, { completed: true, revision: target.revision })
      : this.planner.create(
          {
            title: info.title,
            kind: "task",
            completed: true,
            parentId: null,
            schedule: { type: "day", date: day },
          },
          undefined,
          undefined,
          { classify: info.classify },
        );
    const subtype = this.plugins.details(task.id).subtypes.find((s) => s.typeId === sub.subtypeId);
    const attached =
      subtype ?? this.plugins.write(task.id, sub.subtypeId, { revision: null, data: info.data });
    this.sql.exec(
      "UPDATE workout_task_link SET state=?,taskId=?,revision=?,subtypeRevision=?,metricSource=?,completedHere=? WHERE workoutId=?",
      target ? "matched" : "created",
      task.id,
      task.revision,
      attached.revision,
      source,
      Number(!target?.completed),
      row.id,
    );
  }
  project(row: RecordedWorkout, day: string, sub: ConnectorSubscription, epoch: string) {
    const link = this.link(row.id);
    if (link && link.state !== "review") {
      if (link.state === "created" && link.taskId) {
        const task = this.db.task(link.taskId);
        if (!task) return false;
        const info = sub.describe(row);
        if (
          task.revision === link.revision &&
          (task.currentDay !== day || task.title !== info.title)
        ) {
          const next = this.planner.update(
            task.id,
            {
              revision: task.revision,
              title: info.title,
              schedule: { type: "day", date: day },
            },
            {},
            { classify: info.classify },
          );
          this.sql.exec(
            "UPDATE workout_task_link SET revision=? WHERE workoutId=?",
            next.revision,
            row.id,
          );
        }
        const subtype = this.plugins.db
          .subtypes(task.id, info.title)
          .find((s) => s.typeId === sub.subtypeId);
        if (
          subtype?.data &&
          subtype.revision === link.subtypeRevision &&
          Object.entries(info.data).some(([key, value]) => subtype.data?.[key] !== value)
        ) {
          const next = this.plugins.write(task.id, sub.subtypeId, {
            revision: subtype.revision,
            data: info.data,
          });
          this.sql.exec(
            "UPDATE workout_task_link SET subtypeRevision=? WHERE workoutId=?",
            next.revision,
            row.id,
          );
          this.db.advanceRevision();
        }
      }
      return false;
    }
    const candidates = this.candidates(row, day, sub);
    if (!link)
      this.sql.exec("INSERT INTO workout_task_link(workoutId,state) VALUES(?,'new')", row.id);
    if (!link && (candidates.length === 0 || (candidates.length === 1 && !candidates[0].manual))) {
      this.attach(row, day, sub, candidates[0]?.task);
      return true;
    }
    const options: Record<string, Option> = {};
    for (const { task, manual } of candidates.slice(0, 8)) {
      for (const source of (manual ? ["manual", "wearable"] : ["wearable"]) as Option["source"][]) {
        const label =
          "Link " +
          task.title.slice(0, 90) +
          " (" +
          task.id.slice(0, 8) +
          (manual ? ", count " + (source === "manual" ? "manual log" : "Fitbit") : "") +
          ")";
        options[label] = { id: task.id, revision: task.revision, source };
      }
    }
    const activity = sub.describe(row).title;
    const snapshot = JSON.stringify({
      epoch,
      options,
      day,
      minutes: row.minutes,
      km: row.km,
      activity,
    });
    if (link?.choices === snapshot) return false;
    if (link?.question)
      this.sql.exec(
        "UPDATE agent_inbox SET status='stale' WHERE id=? AND status='pending'",
        link.question,
      );
    const question = "workout-" + crypto.randomUUID();
    this.sql.exec(
      "UPDATE workout_task_link SET state='review',question=?,choices=? WHERE workoutId=?",
      question,
      snapshot,
      row.id,
    );
    this.inbox().publish("question", {
      id: question,
      title: "Match recorded " + activity,
      body:
        day +
        " · " +
        Math.round(row.minutes) +
        " active min" +
        (row.km === null ? "" : " · " + row.km + " km"),
      choices: [...Object.keys(options), separate, dismiss],
    });
    return true;
  }
  decide(question: string, answer: string | undefined, active: boolean) {
    const link = this.sql
      .exec<Link>("SELECT * FROM workout_task_link WHERE question=? AND state='review'", question)
      .toArray()[0];
    if (!link) return;
    if (!answer || answer === dismiss) {
      this.sql.exec("UPDATE workout_task_link SET state='dismissed' WHERE question=?", question);
      return;
    }
    const { epoch, options } = JSON.parse(link.choices) as {
      epoch: string;
      options: Record<string, Option>;
    };
    const sub = this.plugins.connectorSubscriptions(
      "google-health.workout",
      1,
      new Map([["fitness", epoch]]),
    )[0];
    if (!active || !sub) throw new PlannerError(409, "Workout tracking changed.");
    const saved = this.sql
      .exec<Omit<RecordedWorkout, "running"> & { day: string; running: number }>(
        "SELECT * FROM connected_workout WHERE id=?",
        link.workoutId,
      )
      .one();
    const row = { ...saved, running: !!saved.running };
    const option = Object.hasOwn(options, answer) ? options[answer] : undefined;
    if (answer !== separate && !option)
      throw new PlannerError(400, "Choose an available workout match.");
    const task =
      option && this.candidates(row, row.day, sub).find((c) => c.task.id === option.id)?.task;
    if (option && (!task || task.revision !== option.revision))
      throw new PlannerError(409, "The planned workout changed. Review the current task.");
    this.attach(row, row.day, sub, task, option?.source);
    this.db.advanceRevision();
  }
  remove(id: string) {
    const link = this.link(id);
    if (!link) return;
    if (link.question)
      this.sql.exec(
        "UPDATE agent_inbox SET status='stale' WHERE id=? AND status='pending'",
        link.question,
      );
    const task = link.taskId && this.db.task(link.taskId);
    if (!task) return;
    if (link.state === "created") {
      if (task.revision !== link.revision) return;
      const meta = this.sql
        .exec<{ edited: number }>(
          `SELECT EXISTS(SELECT 1 FROM task_subtype WHERE taskId=? AND source!='automatic' AND (typeId!='fitness.activity' OR revision!=?)) OR
        EXISTS(SELECT 1 FROM plugin_metric_observation WHERE taskId=?) OR EXISTS(SELECT 1 FROM dependency WHERE prerequisite=? OR dependent=?) OR EXISTS(SELECT 1 FROM task WHERE parentId=?) OR EXISTS(SELECT 1 FROM day_page WHERE instr(document,?)>0) OR EXISTS(SELECT 1 FROM goal_task_link WHERE taskId=?) OR EXISTS(SELECT 1 FROM reminder_rule WHERE taskId=?) AS edited`,
          task.id,
          link.subtypeRevision,
          task.id,
          task.id,
          task.id,
          task.id,
          task.id,
          task.id,
          task.id,
        )
        .one().edited;
      if (!meta) this.planner.remove(task.id, task.revision);
    } else if (link.completedHere && task.completed) {
      const manual = this.sql
        .exec(
          "SELECT 1 FROM plugin_metric_observation WHERE taskId=? AND typeId='fitness.activity' LIMIT 1",
          task.id,
        )
        .toArray().length;
      if (!manual) this.planner.update(task.id, { revision: task.revision, completed: false });
    }
  }
}
