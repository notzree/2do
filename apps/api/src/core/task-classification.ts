import type { ClassificationJob } from "../db/task-plugins.ts";
import type { CommitTaskWrite, PlannerDatabase } from "../interfaces/database.ts";
import type { Task } from "../interfaces/plan.ts";
import { classificationThreshold, type TaskClassifier } from "../interfaces/task-classifier.ts";
import type { TaskPlugins } from "./task-plugins.ts";
import { PlannerError } from "./planner.ts";
import { withProviderDeadline } from "./provider-deadline.ts";

const maxAttempts = 3;
const leaseTime = 60_000;
const batchWindow = 1_000;

type Scores = Readonly<Record<string, number>>;

type ClassificationRequest = {
	job: ClassificationJob;
	title: string | undefined;
	candidates: ReturnType<TaskPlugins["enabledTypes"]>;
};

export class TaskClassification {
	constructor(
		private readonly planner: Pick<PlannerDatabase, "task">,
		private readonly plugins: TaskPlugins,
		private readonly classifier: TaskClassifier,
		private readonly batchSize = 8,
	) {}

	enqueue(task: Task, now = Date.now(), rawInput?: string) {
		if (this.plugins.enabledTypes(task.kind).length === 0) {
			this.plugins.db.supersedeCaptureInput(task.id, now);
			return;
		}
		const due = this.batchSize === 1 ? now : (Math.floor(now / batchWindow) + 1) * batchWindow;
		this.plugins.db.enqueue(task.id, due, rawInput);
	}

	request(taskId: string) {
		const task = this.planner.task(taskId);
		if (!task) throw new PlannerError(404, "Task not found");
		const enabled = this.plugins.enabledTypes(task.kind);
		if (!enabled.length) throw new PlannerError(409, "Enable a task plugin to classify this task.");
		this.plugins.db.requestClassification(taskId, Date.now());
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
				const result = await this.evaluate(job);
				// Reserve in memory outside the retryable storage transaction.
				const refill = waiting > 0;
				if (refill) waiting--;
				job = await this.complete(commit, job, result, refill ? claimNext : undefined);
			}
		};
		const outcomes = await Promise.allSettled(wave.jobs.map(drain));
		const failure = outcomes.find(outcome => outcome.status === "rejected");
		if (failure) throw failure.reason;
	}

	private async evaluate(job: ClassificationJob) {
		let scores: Scores = {};
		let request: ClassificationRequest | undefined;
		try {
			const task = this.planner.task(job.taskId);
			const candidates = task ? this.plugins.enabledTypes(task.kind) : [];
			request = { job, title: task?.title, candidates };
			if (task && candidates.length) {
				const input = {
					taskId: job.taskId,
					title: job.rawInput ?? task.title,
					candidates: candidates.map(({ definition }) => ({
						typeId: definition.id,
						instructions: definition.classification.instructions,
					})),
				};
				const results = await withProviderDeadline(job.leaseUntil, signal =>
					this.classifier.classify([input], signal),
				);
				scores = results.find(result => result.taskId === job.taskId)?.scores ?? {};
			}
			return { request, scores };
		} catch {
			// Reconcile the current plugin epochs even on a provider failure. A removed
			// candidate no longer requires a score, including on the last attempt.
			if (request) return { request, scores: {} };
			console.warn({ event: "task_classification_prepare_error", attempt: job.attempts });
			return undefined;
		}
	}

	private async complete(
		commit: CommitTaskWrite,
		job: ClassificationJob,
		result: { request: ClassificationRequest; scores: Scores } | undefined,
		refill?: () => ClassificationJob | undefined,
	) {
		const retry = () => commit(() => {
			this.retry(job);
			return refill?.();
		});
		if (!result) return retry();
		let projectionFailed = false;
		try {
			return await commit(() => {
				try {
					this.settle(result.request, result.scores);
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
		{ job, title, candidates }: ClassificationRequest,
		scores: Scores,
	) {
		const db = this.plugins.db;
		const task = this.planner.task(job.taskId);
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
		// A newer title, a reclaimed lease or a recreated task owns a different token/attempt.
		if (!db.finish(job)) return;
		const existing = new Map(db.subtypes(task.id, title).map((s) => [s.typeId, s]));
		const stored = new Map(db.storedTypes(task.id).map(row => [row.typeId, row]));
		const incompatible = new Set(current.flatMap(({ definition }) => {
			const row = stored.get(definition.id);
			return row && row.version !== definition.schemaVersion ? [definition.id] : [];
		}));
		let winner: string | undefined;
		let highestScore = classificationThreshold;
		// Strict comparison also keeps the first registered subtype on a tie.
		for (const { definition } of current) {
			if (incompatible.has(definition.id) || existing.get(definition.id)?.data === null) continue;
			const score = scores[definition.id];
			if (score > highestScore) {
				winner = definition.id;
				highestScore = score;
			}
		}
		const decisions = current.map(({ definition, epoch }) => {
			const matched = definition.id === winner;
			const prior = existing.get(definition.id);
			if (prior?.source === "manual" || incompatible.has(definition.id))
				return { typeId: definition.id, epoch, matched };
			if (!matched) {
				// Include automatic rows hidden by a rename; most candidates have no row at all.
				if (stored.get(definition.id)?.source === "automatic")
					this.plugins.removeAutomatic(task, definition.id);
			} else {
				const record = prior
					?? this.plugins.store(task.id, definition, "automatic", { ...definition.initialData, ...definition.fromTitle?.(job.rawInput ?? title) }, title);
				this.plugins.extractTitle?.(task, definition, record, job.rawInput ?? title);
			}
			return { typeId: definition.id, epoch, matched };
		});
		if (decisions.length)
			db.saveResult({ taskId: task.id, title, checkedAt: new Date().toISOString(), decisions });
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
