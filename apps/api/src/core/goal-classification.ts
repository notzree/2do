import { CoreInput, type GoalCaptureContext } from "../interfaces/core-type.ts";
import { selectSubtype, type CoreClassifier } from "../interfaces/core-classifier.ts";
import type { GoalDatabase } from "../db/goals.ts";
import type { TitleExtractor } from "../extractors/clairic.ts";
import type { GoalChange, GoalRecord } from "../interfaces/goals.ts";
import type { TaskPlugins } from "./task-plugins.ts";
import { scoreInput, parseGoalInput } from "./core-capture.ts";
import { reportingDay } from "../interfaces/plugin-reports.ts";

export class GoalClassification {
  constructor(
    private readonly db: GoalDatabase,
    private readonly plugins: TaskPlugins,
    private readonly classifier: CoreClassifier,
    private readonly extract: TitleExtractor,
  ) {}

  enqueue(
    id: string,
    revision: string,
    document: GoalRecord,
    extractTarget: boolean,
    extractCheckIn: boolean,
    referenceDate?: string,
    raw = document.title,
  ) {
    const classifySubtype =
      !document.measurement &&
      !document.dailyMetric &&
      !document.subtype &&
      document.subtypeSource !== "manual";
    if (
      !extractTarget &&
      !extractCheckIn &&
      (!classifySubtype || !this.plugins.candidatesFor("goal").length)
    ) {
      this.plugins.db.cancelGoalClassification(id);
      return;
    }
    this.plugins.db.enqueueGoal(id, raw, {
      action: "goal",
      revision,
      referenceDate: referenceDate ?? reportingDay(document.timeZone),
      extractTarget,
      extractCheckIn,
      classifySubtype,
    });
  }

  preservePending(id: string, revision: string, change?: GoalChange) {
    const pending = this.plugins.db.pendingGoal(id);
    if (!pending || pending.due === null || pending.capture?.action !== "goal") return;
    const capture = { ...pending.capture, revision };
    if (change?.action === "edit") {
      capture.extractTarget = false;
      capture.extractCheckIn = false;
      if (change.subtype !== undefined || change.measurement !== undefined)
        capture.classifySubtype = false;
    }
    if (change?.action === "subtype") capture.classifySubtype = false;
    if (change?.action === "check-in") capture.extractCheckIn = false;
    if (!capture.extractTarget && !capture.extractCheckIn && !capture.classifySubtype) {
      this.plugins.db.cancelGoalClassification(id);
      return;
    }
    this.plugins.db.enqueueGoal(id, pending.rawInput!, capture);
  }

  async evaluate(id: string, raw: string, context: GoalCaptureContext, signal: AbortSignal) {
    const row = this.db.row(id);
    if (!row || row.revision !== context.revision) return () => {};
    const input = new CoreInput("goal", raw);
    const candidates = context.classifySubtype ? this.plugins.candidatesFor("goal") : [];
    const scores = await scoreInput(this.classifier, id, input, candidates, signal);
    if (
      candidates.some(
        ({ typeId }) =>
          !Number.isFinite(scores[typeId]) || scores[typeId] < 0 || scores[typeId] > 1,
      )
    )
      throw new Error("Missing goal subtype score");
    const winner = selectSubtype(
      candidates.map((c) => c.typeId),
      scores,
    );
    const definition = candidates.find((c) => c.typeId === winner)?.definition;
    const parsed = await parseGoalInput(input, context, definition, this.extract, signal);
    return () => {
      const current = this.db.row(id);
      if (!current || current.revision !== context.revision) return;
      if (
        context.classifySubtype &&
        !sameCandidates(this.plugins.candidatesFor("goal"), candidates)
      ) {
        this.plugins.db.enqueueGoal(id, raw, context);
        return;
      }
      const next = { ...current.document, ...parsed.coreParsed() };
      const [attachment] = parsed.subtypes();
      if (attachment && definition) {
        next.subtype = {
          typeId: attachment.typeId,
          version: definition.version,
          data: attachment.data,
        };
        next.subtypeSource = "automatic";
      }
      if (JSON.stringify(next) !== JSON.stringify(current.document)) this.db.update(id, next);
    };
  }
}

function sameCandidates(
  a: { typeId: string; epoch: string }[],
  b: { typeId: string; epoch: string }[],
) {
  return (
    a.length === b.length &&
    a.every((candidate, i) => candidate.typeId === b[i].typeId && candidate.epoch === b[i].epoch)
  );
}
