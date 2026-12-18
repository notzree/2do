import { and, eq, exists, inArray, isNotNull, isNull, lte, min, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { taskSubtype, type TaskDetails, type TaskSubtype } from "../interfaces/task-plugins.ts";
import type { PlannerStore } from "./planner.ts";
import { connectedWorkouts, workoutLinks } from "./report-schema.ts";
import { WorkflowDatabase } from "./plugin-workflows.ts";
import { SqlitePluginReportDatabase } from "./plugin-reports.ts";
import type { FitnessCatalog } from "../core/fitness-catalog.ts";
import {
	classificationResults,
	extractionJobs,
	installations, pluginSettings, pluginFieldOptions,
	jobs,
	subtypes,
	taskCaptures,
	taskPromptSkips,
	tasks,
	workflowStates,
} from "./schema.ts";

export type ClassificationJob = Pick<
	typeof jobs.$inferSelect,
	"jobId" | "taskId" | "goalId" | "capture" | "token" | "attempts" | "rawInput"
> & { leaseUntil: number };
function lease(job: ClassificationJob) {
	return and(
		eq(jobs.jobId, job.jobId),
		eq(jobs.token, job.token),
		eq(jobs.attempts, job.attempts),
	);
}

function visibleForTitle(title: string | SQL<string>) {
	return or(eq(subtypes.source, "manual"), eq(subtypes.classifiedTitle, title));
}

function subtypeRecord({
	typeId,
	schemaVersion,
	revision,
	source,
	document,
}: typeof subtypes.$inferSelect) {
	return taskSubtype.parse({ typeId, schemaVersion, revision, source, data: document });
}

function classificationStatus(due: number | null | undefined): TaskDetails["classification"] {
	if (due === undefined) return "idle";
	return due === null ? "failed" : "pending";
}

export class SqliteTaskPluginDatabase {
  wearables(ids: string[]) {
    const w = connectedWorkouts, link = workoutLinks;
    const rows = this.db.select({
      taskId: link.taskId, activity: w.activity, start: w.start, minutes: w.minutes,
      elapsedMinutes: w.elapsedMinutes, km: w.km, state: link.state, metricSource: link.metricSource,
    }).from(link).innerJoin(w, eq(w.id, link.workoutId)).where(inArray(link.taskId, ids)).all();
    return new Map(rows.map(({ taskId, state, metricSource, ...workout }) => {
      const mapped = this.fitnessCatalog?.resolve("google-health", workout.activity);
      return [taskId, {
      ...workout,
      ...(mapped && { exercise: { id: mapped.id, label: mapped.label, kind: mapped.kind } }),
      origin: state === "created" ? "created" as const : "matched" as const,
      metricSource: metricSource === "manual" ? "manual" as const : "wearable" as const,
      }];
    }));
  }
	readonly workflows: WorkflowDatabase;
	readonly reports: SqlitePluginReportDatabase;
	constructor(private readonly db: PlannerStore, private readonly fitnessCatalog?: FitnessCatalog, private readonly kv?: DurableObjectStorage["kv"]) {
		this.workflows = new WorkflowDatabase(db);
		this.reports = new SqlitePluginReportDatabase(db);
	}

	originalCapture(taskId: string) {
		return this.db.select({ document: taskCaptures.document }).from(taskCaptures)
			.where(eq(taskCaptures.taskId, taskId)).get()?.document.rawInput;
	}

	storedTypes(taskId: string) {
		return this.db.select({ typeId: subtypes.typeId, source: subtypes.source, version: subtypes.schemaVersion })
			.from(subtypes).where(eq(subtypes.taskId,taskId)).all();
	}

	attachmentsWithoutWorkflow(typeId: string, version: number) {
		return this.db.select({ task: tasks.document, subtype: subtypes })
			.from(subtypes)
			.innerJoin(tasks, eq(tasks.id, subtypes.taskId))
			.leftJoin(workflowStates, and(eq(workflowStates.taskId, subtypes.taskId), eq(workflowStates.typeId, subtypes.typeId)))
			.where(and(eq(subtypes.typeId, typeId), eq(subtypes.schemaVersion, version),
				isNotNull(subtypes.document), isNull(workflowStates.taskId), visibleForTitle(sql<string>`json_extract(${tasks.document}, '$.title')`)))
			.all().map(row => ({ task: row.task, subtype: subtypeRecord(row.subtype) }));
	}

	transaction<T>(write: () => T) {
		return this.db.transaction(write);
	}

  savedSettings(pluginId: string) {
    const rows = this.db.select().from(pluginSettings).where(eq(pluginSettings.pluginId, pluginId)).all();
    return new Map(rows.map(row => [row.key, row.value]));
  }

  setSetting(pluginId: string, key: string, value: string) {
    this.db.insert(pluginSettings).values({ pluginId, key, value })
      .onConflictDoUpdate({ target: [pluginSettings.pluginId, pluginSettings.key], set: { value } }).run();
  }

  fieldOptions(typeId: string, fieldPath: string) {
    const t = pluginFieldOptions;
    return this.db.select({ label: t.label }).from(t).where(and(eq(t.typeId, typeId), eq(t.fieldPath, fieldPath)))
      .orderBy(t.normalized).all().map(row => row.label);
  }

  rememberOption(typeId: string, fieldPath: string, label: string) {
    const normalized = label.normalize("NFKC").toLowerCase();
    const t = pluginFieldOptions;
    this.db.insert(t).values({ typeId, fieldPath, normalized, label }).onConflictDoNothing().run();
    return this.db.select({ label: t.label }).from(t).where(and(eq(t.typeId, typeId),
      eq(t.fieldPath, fieldPath), eq(t.normalized, normalized))).get()!.label;
  }

	installations() {
		return new Map(
			this.db
				.select()
				.from(installations)
				.all()
				.map(({ id, epoch }) => [id, epoch]),
		);
	}
	setEnabled(id: string, enabled: boolean) {
		return enabled
			? !!this.db
					.insert(installations)
					.values({ id, epoch: crypto.randomUUID() })
					.onConflictDoNothing()
					.returning()
					.get()
			: !!this.db.delete(installations).where(eq(installations.id, id)).returning().get();
	}
	automaticToRecheck(typeId: string, enabledPeers: string[]) {
		const peer = alias(subtypes, "peer");
		const title = sql<string>`json_extract(${tasks.document}, '$.title')`;
		const competingMatch = enabledPeers.length
			? exists(this.db.select({ id: peer.taskId }).from(peer).where(and(
				eq(peer.taskId, subtypes.taskId),
				inArray(peer.typeId, enabledPeers),
				eq(peer.source, "automatic"),
				eq(peer.classifiedTitle, title),
			)))
			: undefined;
		return this.db
			.select({ id: subtypes.taskId })
			.from(subtypes)
			.innerJoin(tasks, eq(tasks.id, subtypes.taskId))
			.where(
				and(
					eq(subtypes.typeId, typeId),
					eq(subtypes.source, "automatic"),
					or(sql`${subtypes.classifiedTitle} IS NOT ${title}`, competingMatch),
				),
			)
			.all()
			.map((row) => row.id);
	}
	subtypes(taskId: string, title: string): TaskSubtype[] {
		return this.db
			.select()
			.from(subtypes)
			.where(and(eq(subtypes.taskId, taskId), visibleForTitle(title)))
			.orderBy(subtypes.typeId)
			.all()
			.map(subtypeRecord);
	}

	extracting(ids: string[]) {
		const rows = this.db.selectDistinct({ id: extractionJobs.taskId }).from(extractionJobs)
			.where(inArray(extractionJobs.taskId, ids)).all();
		return new Set(rows.map(({ id }) => id));
	}

	summaryRows(ids: string[], enabledTypes: ReadonlySet<string>) {
		const rows = this.db
			.select({ task: tasks.document, jobId: jobs.taskId, due: jobs.due, attempts: jobs.attempts })
			.from(tasks)
			.leftJoin(jobs, eq(tasks.id, jobs.taskId))
			.where(inArray(tasks.id, ids))
			.all();
		type SummarySubtype = {
			subtype: TaskSubtype;
			state: Pick<typeof workflowStates.$inferSelect, "version" | "document"> | null;
		};
		const matches = new Map<string, SummarySubtype[]>();
		if (enabledTypes.size) {
			const found = this.db
				.select({ subtype: subtypes, state: { version: workflowStates.version, document: workflowStates.document } })
				.from(subtypes)
				.innerJoin(tasks, eq(tasks.id, subtypes.taskId))
				.leftJoin(workflowStates, and(eq(workflowStates.taskId, subtypes.taskId), eq(workflowStates.typeId, subtypes.typeId)))
				.where(
					and(
						inArray(subtypes.taskId, ids),
						isNotNull(subtypes.document),
						visibleForTitle(sql<string>`json_extract(${tasks.document}, '$.title')`),
					),
				)
				.orderBy(subtypes.typeId)
				.all();
			for (const { subtype, state } of found) {
				if (!enabledTypes.has(subtype.typeId)) continue;
				const list = matches.get(subtype.taskId) ?? [];
				list.push({ subtype: subtypeRecord(subtype), state });
				matches.set(subtype.taskId, list);
			}
		}
		const skipped = new Map<string, Set<string>>();
		if (matches.size) {
			const preferences = this.db
				.select()
				.from(taskPromptSkips)
				.where(inArray(taskPromptSkips.taskId, [...matches.keys()]))
				.all();
			for (const { taskId, promptId } of preferences) {
				const set = skipped.get(taskId) ?? new Set<string>();
				set.add(promptId);
				skipped.set(taskId, set);
			}
		}
		return rows.map(({ task, jobId, due, attempts }) => ({
			task, due, attempts,
			classification: classificationStatus(jobId === null ? undefined : due),
			subtypes: matches.get(task.id) ?? [],
			skipped: skipped.get(task.id),
		}));
	}

	setPromptSkipped(taskId: string, promptId: string, skipped: boolean) {
		if (skipped)
			this.db.insert(taskPromptSkips).values({ taskId, promptId }).onConflictDoNothing().run();
		else
			this.db
				.delete(taskPromptSkips)
				.where(and(eq(taskPromptSkips.taskId, taskId), eq(taskPromptSkips.promptId, promptId)))
				.run();
	}

	putSubtype(
		taskId: string,
		{ typeId, data, ...fields }: TaskSubtype,
		classifiedTitle: string | null,
	) {
		const changes = { ...fields, document: data, classifiedTitle };
		this.db
			.insert(subtypes)
			.values({ taskId, typeId, ...changes })
			.onConflictDoUpdate({
				target: [subtypes.taskId, subtypes.typeId],
				set: changes,
			})
			.run();
	}
	confirmAutomatic(taskId: string, typeId: string, revision: string) {
		return this.db.update(subtypes)
			.set({ source: "manual", classifiedTitle: null, revision: crypto.randomUUID() })
			.where(and(eq(subtypes.taskId, taskId), eq(subtypes.typeId, typeId),
				eq(subtypes.source, "automatic"), eq(subtypes.revision, revision)))
			.returning({ revision: subtypes.revision }).get();
	}
	removeAutomatic(taskId: string, typeId: string) {
		this.db
			.delete(subtypes)
			.where(
				and(
					eq(subtypes.taskId, taskId),
					eq(subtypes.typeId, typeId),
					eq(subtypes.source, "automatic"),
				),
			)
			.run();
	}
	cancelClassification(taskId: string) {
		this.db.delete(jobs).where(eq(jobs.taskId, taskId)).run();
	}
	enqueue(taskId: string, due: number, rawInput?: string, capture?: import("../interfaces/core-type.ts").TaskCaptureContext) {
		const changes = { token: crypto.randomUUID(), due, attempts: 0, rawInput: rawInput ?? null, capture: capture ?? null };
		this.db
			.insert(jobs)
			.values({ taskId, ...changes })
			.onConflictDoUpdate({ target: jobs.taskId, set: changes })
			.run();
	}
	pendingCapture(taskId: string) {
		const row = this.db.select({capture: jobs.capture}).from(jobs).where(eq(jobs.taskId, taskId)).get();
		return row?.capture && row.capture.action !== "goal" ? row.capture : undefined;
	}

	protectCaptureEdit(task: import("../interfaces/plan.ts").Task, previous: import("../interfaces/plan.ts").Task,
		patch?: import("../interfaces/plan.ts").PatchTask) {
		const capture = this.pendingCapture(task.id);
		if (!capture || capture.revision !== previous.revision) return;
		const protectedFields = new Set(capture.protectedFields);
		for (const field of ["schedule","due","durationMinutes","reminder","meeting","recurrence","study","currentDay","tags","inferredTags"] as const) {
			if (patch && Object.hasOwn(patch, field) || JSON.stringify(previous[field]) !== JSON.stringify(task[field])) protectedFields.add(field);
		}
		if (patch?.tags) protectedFields.add("inferredTags");
    if (patch?.inheritReminder) protectedFields.add("reminder");
		if (patch?.deadlineEventId !== undefined) protectedFields.add("due");
		if (protectedFields.has("schedule")) protectedFields.add("currentDay");
		this.db.update(jobs).set({capture: {...capture, revision:task.revision, protectedFields:[...protectedFields]}})
			.where(eq(jobs.taskId, task.id)).run();
	}

	bindManualCapture(taskId: string, revision: string) {
		this.db.update(jobs).set({ capture: sql`json_set(${jobs.capture}, '$.explicitRevision', ${revision})` })
			.where(and(eq(jobs.taskId, taskId), isNotNull(jobs.capture))).run();
	}

	pendingGoal(goalId: string) {
		return this.db.select({capture: jobs.capture, rawInput: jobs.rawInput, due: jobs.due})
			.from(jobs).where(eq(jobs.goalId, goalId)).get();
	}

	retryGoal(goalId: string) {
		return !!this.db.update(jobs).set({token: crypto.randomUUID(), due: Date.now(), attempts: 0})
			.where(and(eq(jobs.goalId, goalId), isNull(jobs.due))).returning({id: jobs.jobId}).get();
	}
	enqueueGoal(goalId: string, rawInput: string, capture: import("../interfaces/core-type.ts").GoalCaptureContext) {
		const changes = { token: crypto.randomUUID(), due: Date.now(), attempts: 0, rawInput, capture };
		this.db.insert(jobs).values({goalId, ...changes})
			.onConflictDoUpdate({target: jobs.goalId, set: changes}).run();
	}
	cancelGoalClassification(goalId: string) {
		this.db.delete(jobs).where(eq(jobs.goalId, goalId)).run();
	}

	supersedeCaptureInput(taskId: string, now = Date.now()) {
		// Give the rename a fresh lease and retry budget if a capture job already exists.
		this.db
			.update(jobs)
			.set({ token: crypto.randomUUID(), due: now, attempts: 0, rawInput: null, capture: null })
			.where(and(eq(jobs.taskId, taskId), isNotNull(jobs.rawInput)))
			.run();
	}
	classification(taskId: string) {
		const job = this.db.select({ due: jobs.due }).from(jobs).where(eq(jobs.taskId, taskId)).get();
		return classificationStatus(job?.due);
	}
	requestClassification(taskId: string, due: number, directInput?: string) {
		// An active lease already represents this request. A failed lease retains its capture input.
		const capture = this.db
			.select({ document: taskCaptures.document })
			.from(taskCaptures)
			.where(and(eq(taskCaptures.taskId, taskId), eq(taskCaptures.currentInput, true)))
			.get();
		this.db
			.insert(jobs)
			.values({ taskId, due, token: crypto.randomUUID(), rawInput: capture?.document.rawInput ?? directInput })
			.onConflictDoUpdate({
				target: jobs.taskId,
				set: { due, token: crypto.randomUUID(), attempts: 0 },
				setWhere: sql`${jobs.due} IS NULL`,
			})
			.run();
	}
	saveResult(result: typeof classificationResults.$inferInsert) {
		this.db
			.insert(classificationResults)
			.values(result)
			.onConflictDoUpdate({ target: classificationResults.taskId, set: result })
			.run();
	}
	lastResult(taskId: string, title: string, epochs: ReadonlyMap<string, string>) {
		const result = this.db
			.select()
			.from(classificationResults)
			.where(and(eq(classificationResults.taskId, taskId), eq(classificationResults.title, title)))
			.get();
		const decisions = result?.decisions.filter((d) => epochs.get(d.typeId) === d.epoch);
		if (!result || !decisions?.length) return;
		return {
			checkedAt: result.checkedAt,
			evaluated: decisions.map((d) => d.typeId),
			matched: decisions.filter((d) => d.matched).map((d) => d.typeId),
		};
	}
  captureResumeAt(now = Date.now()) {
    const resumeAt = this.kv?.get<number>("classification:resume-at");
    return resumeAt && resumeAt > now ? resumeAt : undefined;
  }
  deferForQuota(job: ClassificationJob, now = Date.now()) {
    const resumeAt = new Date(now).setUTCHours(24, 0, 0, 0);
    // Release only our own lease. Rotate its token since its retry count
    // is restored and a future attempt could otherwise reuse that count.
    const released = this.db.update(jobs)
      .set({ due: resumeAt, attempts: Math.max(0, job.attempts - 1), token: crypto.randomUUID() })
      .where(and(lease(job), eq(jobs.due, job.leaseUntil)))
      .returning({ id: jobs.jobId }).get();
    if (released) this.kv?.put("classification:resume-at", resumeAt);
  }
  nextDue() {
    const due = this.db.select({ due: min(jobs.due) }).from(jobs).get()!.due;
    return due === null ? null : Math.max(due, this.captureResumeAt() ?? due);
  }
	claimDue(now: number, limit: number, leaseUntil: number, maxAttempts: number, lookAhead = 0) {
    if (this.captureResumeAt(now)) return { jobs: [], waiting: 0 };
		// SQLite orders equal deadlines by rowid in the existing due index. A UUID
		// tiebreaker would sort every row sharing a capture window before applying LIMIT.
		const ready = this.db.select({
			jobId: jobs.jobId, taskId: jobs.taskId, goalId: jobs.goalId, capture: jobs.capture, token: jobs.token, attempts: jobs.attempts, rawInput: jobs.rawInput,
		}).from(jobs).where(lte(jobs.due, now)).orderBy(jobs.due, sql`rowid`).limit(limit + lookAhead).all();
		const expired = ready.filter(job => job.attempts >= maxAttempts).map(job => job.jobId);
		if (expired.length) this.db.update(jobs).set({ due: null }).where(inArray(jobs.jobId, expired)).run();
		const eligible = ready.filter(job => job.attempts < maxAttempts);
		const claimed = eligible.slice(0, limit);
		if (claimed.length) this.db.update(jobs)
			.set({ due: leaseUntil, attempts: sql`${jobs.attempts} + 1` })
			.where(inArray(jobs.jobId, claimed.map(job => job.jobId))).run();
		return {
			jobs: claimed.map(job => ({ ...job, attempts: job.attempts + 1, leaseUntil })),
			waiting: eligible.length - claimed.length,
		};
	}
	finish(job: ClassificationJob) {
		return !!this.db
			.delete(jobs)
			.where(and(lease(job), isNotNull(jobs.due)))
			.returning()
			.get();
	}
	retry(job: ClassificationJob, due: number | null) {
		this.db
			.update(jobs)
			.set({ due })
			.where(and(lease(job), isNotNull(jobs.due)))
			.run();
	}
}
