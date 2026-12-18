import { CoreInput, type CoreFields } from "../interfaces/core-type.ts";
import { parsePlannerInput } from "./core-capture.ts";
import type { TitleExtractor } from "../extractors/clairic.ts";
import { eq } from "drizzle-orm";
import type { PlannerStore } from "../db/planner.ts";
import { readNotebookPages } from "../db/notebook.ts";
import { days, taskCaptures } from "../db/schema.ts";
import { ownsImage } from "../db/planner-images.ts";
import type { CommitTaskWrite } from "../interfaces/database.ts";
import {
	emptyPage,
	type DayPage,
	type NotebookDoc,
	type WritePage,
} from "../interfaces/notebook.ts";
import { createTask } from "../interfaces/plan.ts";
import { Planner, PlannerError } from "./planner.ts";
import type { PlannerGoals } from "./goals.ts";
import { plannerGoals } from "../db/schema.ts";
import type { TaskPlugins } from "./task-plugins.ts";

function references(doc: NotebookDoc) {
	return new Set(
		doc.content.flatMap((node) =>
			node.type === "taskRef" || node.type === "graphRef" ? [node.attrs.id] : [],
		),
	);
}
export class Notebook {
	constructor(
		private readonly db: PlannerStore,
		private readonly planner: Planner,
		private readonly commit: CommitTaskWrite,
		private readonly plugins: TaskPlugins,
		private readonly goals: PlannerGoals,
		private readonly extract?: TitleExtractor,
		private readonly classification?: import("./task-classification.ts").CoreClassification,
	) {}
	private row(day: string) {
		return this.db.select().from(days).where(eq(days.day, day)).get();
	}
	readDay(day: string): DayPage {
		const row = this.row(day);
		return row ? { version: 1, revision: row.revision, doc: row.document } : emptyPage();
	}
	readDays(dates: string[]) {
		const pages = readNotebookPages(this.db, dates);
		return dates.map(date => ({ date, page: pages.get(date) ?? emptyPage() }));
	}
	readTaskCapture(id: string) {
		this.planner.get(id);
		return (
			this.db.select().from(taskCaptures).where(eq(taskCaptures.taskId, id)).get()?.document ?? null
		);
	}
	async saveDay(
		day: string,
		draft: WritePage,
		onCommit?: () => void,
		rebase?: (current: DayPage) => WritePage | null,
	): Promise<DayPage> {
		// Zod has already normalized object keys and defaults. Hash before opening storage transactions.
		const digest = await crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode(JSON.stringify(draft)),
		);
		const commandHash = Array.from(new Uint8Array(digest), (byte) =>
			byte.toString(16).padStart(2, "0"),
		).join("");
		const deferred = new Set<string>();
		const captures = new Map<string, CoreFields["task" | "event"]>();
		// Replays and stale writes need no inference. Recheck the revision in the transaction after inference.
		if (this.extract && (this.row(day)?.revision ?? 0) === draft.revision) {
			for (let i = 0; i < draft.newTasks.length; i += 8) {
				await Promise.all(draft.newTasks.slice(i, i + 8).map(async (task) => {
					const kind = this.plugins.captureKind(task.typeId, task.kind) ?? "task";
					if (this.classification?.deferCapture(kind)) {
						deferred.add(task.id);
						return;
					}
					const input = new CoreInput(kind, task.rawInput ?? task.title);
					const parsed = await parsePlannerInput(input, {
						splitOutline: !task.typeId, timeZone: task.timeZone ?? this.planner.titleZone(),
						defaultDate: day, referenceDate: task.captureDate ?? day,
						deadline: this.plugins.captureTiming(task.typeId) === "deadline",
					}, [], this.extract);
					captures.set(task.id, parsed.coreParsed());
				}));
			}
		}
		return this.commit(() =>
			this.db.transaction(() => {
				const current = this.row(day);
				const revision = current?.revision ?? 0;
				let activeDraft = draft;
				if (revision !== draft.revision) {
					if (current && revision === draft.revision + 1 && current.commandHash === commandHash)
						return { version: 1, revision, doc: current.document };
					if (rebase) {
						const latest: DayPage = current
							? { version: 1, revision, doc: current.document }
							: emptyPage();
						const rebased = rebase(latest);
						if (!rebased) return latest;
						activeDraft = rebased;
					} else {
						throw new PlannerError(
							409,
							"This day changed in another editor. Your draft is still open.",
						);
					}
				}
				const previousRefs = references(current?.document ?? emptyPage().doc);
				const refs = references(activeDraft.doc);
				const goalRefs = new Set(activeDraft.doc.content.flatMap(n=>n.type === "goalRef" ? [n.attrs.id] : []));
				for (const goal of activeDraft.newGoals ?? []) {
					if (!goalRefs.has(goal.id)) throw new PlannerError(409,"New goal needs a document reference");
					const {captureDate, ...input} = goal;
					this.goals.create(input, captureDate ?? day);
				}
				for (const id of goalRefs) if (!this.db.select({id:plannerGoals.id}).from(plannerGoals).where(eq(plannerGoals.id,id)).get())
					throw new PlannerError(404,"Goal not found");
				for (const { id, title, rawInput, typeId, alias, captureDate, timeZone, kind, supportsGoalId } of activeDraft.newTasks) {
					if (!refs.has(id)) throw new PlannerError(409, "New task needs a document reference");
					const input = createTask.parse({
						id, title, kind: this.plugins.captureKind(typeId, kind), supportsGoalId,
						...(this.plugins.captureTiming(typeId) === "deadline" && {schedule: null}),
						titleContext: { defaultDate: day, referenceDate: captureDate ?? day, timeZone },
					});
					const pending = deferred.has(id);
					this.planner.createOutline(input, captures.get(id)?.outline, rawInput, captures.get(id), captureDate, {explicitTypeId:typeId, extractCore:pending || !this.extract});
					if (typeId) this.plugins.attachAtCapture(id, typeId, rawInput, alias, pending);
					if (rawInput !== undefined) {
						this.db
							.insert(taskCaptures)
							.values({
								taskId: id,
								currentInput: true,
								document: { rawInput, notebookDate: day, captureDate, timeZone },
							})
							.run();
					}
				}
				for (const id of refs) if (!previousRefs.has(id)) this.planner.get(id);
				for (const node of activeDraft.doc.content) {
					if (node.type === "image" && !ownsImage(this.db, node.attrs.id))
						throw new PlannerError(404, "Image unavailable");
				}
				onCommit?.();
				const next = { revision: revision + 1, document: activeDraft.doc, commandHash };
				this.db
					.insert(days)
					.values({ day, ...next })
					.onConflictDoUpdate({ target: days.day, set: next })
					.run();
				return { version: 1, revision: next.revision, doc: next.document };
			}),
		);
	}
}
