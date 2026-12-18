import { WorkersAiError } from "../workers-ai.ts";
import { decideCapture } from "./capture-decisions.ts";
import { CoreInput, type TaskCaptureContext } from "../interfaces/core-type.ts";
import { scoreInput, parsePlannerInput } from "./core-capture.ts";
import type { TitleExtractor } from "../extractors/clairic.ts";
import type { Planner } from "./planner.ts";
import type { GoalClassification } from "./goal-classification.ts";
import type { ClassificationJob } from "../db/task-plugins.ts";
import type { CommitTaskWrite, PlannerDatabase } from "../interfaces/database.ts";
import type { Task } from "../interfaces/plan.ts";
import { selectSubtype, type CoreClassifier } from "../interfaces/core-classifier.ts";
import type { TaskPlugins } from "./task-plugins.ts";
import { PlannerError } from "./planner.ts";
import { withProviderDeadline } from "./provider-deadline.ts";

const maxAttempts = 3;
const leaseTime = 60_000;
const batchWindow = 1_000;

function validScore(value: number) { return Number.isFinite(value) && value >= 0 && value <= 1; }

type Scores = Readonly<Record<string, number>>;

type ClassificationRequest = {
	job: ClassificationJob;
	title: string | undefined;
	candidates: ReturnType<TaskPlugins["enabledTypes"]>;
	parsed?: Awaited<ReturnType<typeof parsePlannerInput>>;
	selectionKey?: string;
};

export class CoreClassification {
	constructor(
		private readonly planner: Pick<PlannerDatabase, "task">,
		private readonly plugins: TaskPlugins,
		private readonly classifier: CoreClassifier,
		private readonly batchSize = 8,
    private readonly onClassified?:(task:Task)=>void,
		private readonly capture?: {
			extract: TitleExtractor;
			apply: Planner["applyCapture"];
			goals: GoalClassification;
      tagLabels?: () => string[];
		},
	) {}

	deferCapture(kind: Task["kind"]) {
		return !!this.capture && (!!this.capture.extract.planningIntents || this.plugins.enabledTypes(kind).length > 0);
	}


	enqueue(task: Task, now = Date.now(), rawInput?: string, capture?: TaskCaptureContext) {
		if (!capture && this.plugins.enabledTypes(task.kind).length === 0) {
			this.plugins.db.supersedeCaptureInput(task.id, now);
			return;
		}
		const due = this.batchSize === 1 ? now : (Math.floor(now / batchWindow) + 1) * batchWindow;
		this.plugins.db.enqueue(task.id, due, rawInput, capture);
	}

	request(taskId: string) {
		const task = this.planner.task(taskId);
		if (!task) throw new PlannerError(404, "Task not found");
		const enabled = this.plugins.enabledTypes(task.kind);
		if (!enabled.length && this.plugins.db.classification(taskId) !== "failed") throw new PlannerError(409, "Enable a task plugin to classify this task.");
		this.plugins.db.requestClassification(taskId, Date.now(), task.rawInput);
	}

	async processDue(commit: CommitTaskWrite, now = Date.now()) {
		const db = this.plugins.db;
		const claim = (at: number, limit: number, lookAhead = 0) =>
			db.claimDue(at, limit, Date.now() + leaseTime, maxAttempts, lookAhead);
		// Count one extra wave in the same indexed read. Lease it only as slots free up;
		// later arrivals keep their own durable wake. No empty-queue probes per completion.
		const wave = await commit(() => claim(now, this.batchSize, this.batchSize));
		let waiting = wave.waiting;
		const claimNext = () => claim(Date.now(), 1).jobs[0];
		const drain = async (first: ClassificationJob) => {
			let job: ClassificationJob | undefined = first;
			while (job) {
				const project = await this.prepare(job);
				// Reserve in memory outside the retryable storage transaction.
				const refill = waiting > 0;
				if (refill) waiting--;
				job = await this.complete(commit, job, project, refill ? claimNext : undefined);
			}
		};
		const outcomes = await Promise.allSettled(wave.jobs.map(drain));
		const failure = outcomes.find(outcome => outcome.status === "rejected");
		if (failure) throw failure.reason;
	}

	private async prepare(job: ClassificationJob): Promise<(() => void) | undefined> {
		if (!job.goalId) {
      try {
        const result = await this.evaluate(job);
        if (result) return () => this.settle(result.request, result.scores);
        return;
      } catch (error) {
        if (error instanceof WorkersAiError && error.dailyQuotaExceeded)
          return () => this.plugins.db.deferForQuota(job);
        throw error;
      }
		}
		if (!this.capture || job.capture?.action !== "goal") return;
		try {
			const {goalId, capture, rawInput} = job;
			const goals = this.capture.goals;
			const project = await withProviderDeadline(job.leaseUntil, signal =>
				goals.evaluate(goalId, rawInput ?? "", capture, signal));
			return () => { if (this.plugins.db.finish(job)) project(); };
    } catch (error) {
      if (error instanceof WorkersAiError && error.dailyQuotaExceeded)
        return () => this.plugins.db.deferForQuota(job);
      return;
    }
  }

	private selection(task: Task, candidates: ClassificationRequest["candidates"], scores: Scores) {
		const existing = new Map(this.plugins.db.subtypes(task.id, task.title).map(s => [s.typeId, s]));
		const stored = new Map(this.plugins.db.storedTypes(task.id).map(s => [s.typeId, s]));
		const eligible = candidates.filter(({definition}) => {
			const row = stored.get(definition.id);
			return (!row || row.version === definition.schemaVersion) && existing.get(definition.id)?.data !== null;
		});
		const winner = selectSubtype(eligible.map(({definition}) => definition.id), scores);
		const selected = eligible.filter(({definition}) =>
			definition.id === winner || existing.get(definition.id)?.source === "manual");
		return {existing, stored, winner, selected};
	}

	private extractionKey(taskId: string, selection: ReturnType<CoreClassification["selection"]>) {
		return JSON.stringify(selection.selected.map(({definition, epoch}) => [
			definition.id, epoch, selection.existing.get(definition.id)?.revision,
			this.plugins.workflows.db.state(taskId, definition.id)?.revision,
			this.plugins.workflows.db.job(taskId, definition.id)?.token,
		]));
	}
	private async evaluate(job: ClassificationJob) {
		let scores: Scores = {};
		let request: ClassificationRequest | undefined;
		try {
			const task = job.taskId && this.planner.task(job.taskId);
			const candidates = task ? this.plugins.candidatesFor(task.kind) : [];
			request = {job, title: task ? task.title : undefined, candidates};
			if (task) {
				const input = new CoreInput(task.kind, job.rawInput ?? task.rawInput ?? task.title);
				const context = job.capture;
        const decisions = context && this.capture?.extract.planningIntents
          ? await withProviderDeadline(job.leaseUntil, signal => decideCapture(
              this.classifier, task.id, input, candidates,
              task.tags === undefined ? this.capture?.tagLabels?.() ?? [] : [], signal))
          : undefined;
        scores = decisions?.scores ?? await withProviderDeadline(job.leaseUntil, signal => scoreInput(this.classifier, task.id, input, candidates, signal));
				if (context && context.action !== "goal" && this.capture && candidates.every(({typeId}) => validScore(scores[typeId]))) {
					const selection = this.selection(task, candidates, scores);
					const {existing, selected} = selection;
					request.selectionKey = this.extractionKey(task.id, selection);
					request.parsed = await withProviderDeadline(job.leaseUntil, signal => parsePlannerInput(input, {
							...context, decisions, splitOutline: context.action === "create" && !context.explicitTypeId,
							durationMinutes: context.action === "create" ? context.input.durationMinutes : context.patch.durationMinutes,
						},
						selected.map(({definition}) => {
							const prior = existing.get(definition.id);
							const extractFields = (prior?.source !== "manual" || prior.revision === context.explicitRevision) &&
								!this.plugins.workflows.db.job(task.id, definition.id);
							return { definition, extractFields, data: {
								...definition.initialData, ...(extractFields && definition.fromTitle?.(input.raw())), ...prior?.data,
							} };
						}),
						this.capture!.extract, signal));
				}
			}
			return { request, scores };
    } catch (error) {
      if (error instanceof WorkersAiError && error.dailyQuotaExceeded) throw error;
			// Reconcile the current plugin epochs even on a provider failure. A removed
			// candidate no longer requires a score, including on the last attempt.
			if (request && !job.capture) return { request, scores: {} };
			console.warn({ event: "task_classification_prepare_error", attempt: job.attempts });
			return undefined;
		}
	}

	private async complete(
		commit: CommitTaskWrite,
		job: ClassificationJob,
		project: (() => void) | undefined,
		refill?: () => ClassificationJob | undefined,
	) {
		const retry = () => commit(() => {
			this.retry(job);
			return refill?.();
		});
		if (!project) return retry();
		let projectionFailed = false;
		try {
			return await commit(() => {
				try {
					project();
				} catch (error) {
					projectionFailed = true;
					throw error; // roll back finish, subtype, effects and result together
				}
				return refill?.();
			});
		} catch (error) {
			// Storage/next-alarm failures belong to the platform. Don't consume a
			// task-specific retry for an unsuccessful scheduling transaction.
			if (!projectionFailed) throw error;
			console.warn({ event: "task_classification_settle_error", attempt: job.attempts });
			return retry();
		}
	}

	private settle(
		{ job, title, candidates, parsed, selectionKey }: ClassificationRequest,
		scores: Scores,
	) {
		const db = this.plugins.db;
		let task = job.taskId ? this.planner.task(job.taskId) : undefined;
		if (!task || task.title !== title) {
			db.finish(job);
			return;
		}
		const enabled = this.plugins.enabledTypes(task.kind);
		const epochs = new Map(enabled.map(({ definition, epoch }) => [definition.id, epoch]));
		const current = candidates.filter(
			({ definition, epoch }) => epochs.get(definition.id) === epoch,
		);
		if (
			current.some(({ definition }) => {
				const score = scores[definition.id];
				return !Number.isFinite(score) || score < 0 || score > 1;
			})
		) {
			this.retry(job);
			console.warn({ event: "task_classification_provider_error", count: 1, attempt: job.attempts });
			return;
		}
		const selection = this.selection(task, current, scores);
		const {existing, stored, winner} = selection;
		const capture = job.capture && job.capture.action !== "goal"
			? (job.capture.revision === task.revision ? job.capture : db.pendingCapture(task.id)) : undefined;
		if (!db.finish(job)) return;
		if (capture && (!parsed || enabled.length !== current.length || selectionKey !== this.extractionKey(task.id, selection))) {
			db.enqueue(task.id, Date.now(), job.rawInput ?? undefined, capture);
			return;
		}
		if (parsed && this.capture && capture) {
			const fields = parsed.coreParsed();
			task = this.capture.apply(task, capture, fields, parsed.raw(), fields.outline);
			title = task.title;
		}
		const item = task;
		const classifiedTitle = task.title;
		const decisions = current.map(({ definition, epoch }) => {
			const matched = definition.id === winner;
			const prior = existing.get(definition.id);
			const attachment = parsed?.subtypes().find(s => s.typeId === definition.id);
			const row = stored.get(definition.id);
			if (prior?.source === "manual" && attachment && JSON.stringify(prior.data) !== JSON.stringify(attachment.data))
				this.plugins.store(item.id, definition, "manual", attachment.data);
			if (prior?.source === "manual" || (row && row.version !== definition.schemaVersion))
				return { typeId: definition.id, epoch, matched };
			if (!matched) {
				// Include automatic rows hidden by a rename; most candidates have no row at all.
				if (stored.get(definition.id)?.source === "automatic")
					this.plugins.removeAutomatic(item, definition.id);
			} else {
				if (attachment) {
					this.plugins.store(item.id, definition, "automatic", attachment.data, classifiedTitle);
					return { typeId: definition.id, epoch, matched };
				}
				const record = prior
					?? this.plugins.store(item.id, definition, "automatic", { ...definition.initialData, ...definition.fromTitle?.(job.rawInput ?? classifiedTitle) }, classifiedTitle);
				this.plugins.extractTitle?.(item, definition, record, job.rawInput ?? classifiedTitle);
			}
			return { typeId: definition.id, epoch, matched };
		});
		if (decisions.length)
			db.saveResult({ taskId: task.id, title, checkedAt: new Date().toISOString(), decisions });
    this.onClassified?.(task);
		// Include any newly eligible install that did not contribute a current score.
		const evaluated = new Set(current.map(({ definition }) => definition.id));
		if (enabled.some(({ definition }) => !evaluated.has(definition.id)))
			db.enqueue(task.id, Date.now(), job.rawInput ?? undefined);
	}

	private retry(job: ClassificationJob) {
		this.plugins.db.retry(
			job,
			job.attempts < maxAttempts ? Date.now() + 2_000 * job.attempts : null,
		);
	}
}
