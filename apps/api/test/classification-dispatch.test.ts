import { env, runInDurableObject } from "cloudflare:test";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { withProviderDeadline } from "../src/core/provider-deadline.ts";
import { TaskSummaries } from "../src/core/task-summaries.ts";
import { expect, it, vi } from "vite-plus/test";
import { Planner } from "../src/core/planner.ts";
import { TaskClassification } from "../src/core/task-classification.ts";
import { TaskPlugins } from "../src/core/task-plugins.ts";
import { SqlitePlannerDatabase } from "../src/db/planner.ts";
import { SqliteTaskPluginDatabase } from "../src/db/task-plugins.ts";
import { createTask } from "../src/interfaces/plan.ts";
import type { TaskClassifier } from "../src/interfaces/task-classifier.ts";
import { nutritionPlugin } from "../src/plugins/meal.ts";

function fixture(
	storage: DurableObjectStorage,
	size: number,
	provider: TaskClassifier,
	concurrency = 8,
) {
	const store = drizzle(storage);
	const db = new SqlitePlannerDatabase(store);
	const jobs = new SqliteTaskPluginDatabase(store);
	const plugins = new TaskPlugins(db, jobs, [nutritionPlugin]);
	plugins.setEnabled("nutrition", true);
	const queue = new TaskClassification(db, plugins, provider, concurrency);
	const planner = new Planner(db);
	const ids = Array.from({ length: size }, () => crypto.randomUUID()).sort();
	for (const id of ids) {
		planner.create(createTask.parse({ id, title: "Dinner" }));
		jobs.enqueue(id, 1000);
	}
	const run = () => queue.processDue(async (write) => db.transaction(write), 1000);
	const saved = () =>
		storage.sql
			.exec<{ taskId: string }>("SELECT taskId FROM task_classification_result ORDER BY taskId")
			.toArray()
			.map((row) => row.taskId);
	return { db, plugins, jobs, ids, run, saved };
}

it("saves eight healthy jobs including the ninth arrival while the first provider call is held", async () => {
	await runInDurableObject(env.USER_PLANNER.getByName(crypto.randomUUID()), async (_, ctx) => {
		const hold = Promise.withResolvers<void>();
		let active = 0,
			peak = 0,
			calls = 0;
		const f = fixture(ctx.storage, 9, {
			async classify(inputs) {
				return Promise.all(
					inputs.map(async ({ taskId }) => {
						calls++;
						peak = Math.max(peak, ++active);
						try {
							if (taskId === f.ids[0]) await hold.promise;
							else await scheduler.wait(1);
							return { taskId, scores: { "nutrition.meal": 0 } };
						} finally {
							active--;
						}
					}),
				);
			},
		});
		const run = f.run();
		try {
			await expect.poll(f.saved, { timeout: 1000, interval: 10 }).toEqual(f.ids.slice(1));
			expect(calls).toBe(9);
			expect(peak).toBe(8);
		} finally {
			hold.resolve();
			await run;
		}
		expect(f.saved()).toEqual(f.ids);
		expect(f.jobs.nextDue()).toBeNull();
	});
});

it.each(["prepare", "save"])(
	"isolates a deterministic %s failure and exhausts only its own retry budget",
	async (stage) => {
		await runInDurableObject(env.USER_PLANNER.getByName(crypto.randomUUID()), async (_, ctx) => {
			const f = fixture(ctx.storage, 3, {
				async classify(inputs) {
					return inputs.map(({ taskId }) => ({ taskId, scores: { "nutrition.meal": 1 } }));
				},
			});
			const [bad, ...healthy] = f.ids;
			if (stage === "prepare") {
				const task = f.db.task.bind(f.db);
				vi.spyOn(f.db, "task").mockImplementation((id) => {
					if (id === bad) throw Error("Unreadable task");
					return task(id);
				});
			} else {
				const save = f.jobs.saveResult.bind(f.jobs);
				vi.spyOn(f.jobs, "saveResult").mockImplementation((result) => {
					if (result.taskId === bad) throw Error("Rejected projection");
					save(result);
				});
			}
			for (let attempt = 1; attempt <= 3; attempt++) {
				await f.run();
				expect(f.saved()).toEqual(healthy);
				expect(f.jobs.subtypes(bad, "Dinner")).toEqual([]);
				expect(f.jobs.classification(bad)).toBe(attempt < 3 ? "pending" : "failed");
				if (attempt < 3)
					ctx.storage.sql.exec("UPDATE task_classification SET due=1000 WHERE taskId=?", bad);
			}
			expect(f.jobs.nextDue()).toBeNull();
		});
	},
);

it("releases the caller at its deadline even if the provider resolves after cancellation", async () => {
	const late = Promise.withResolvers<string>();
	let signal: AbortSignal | undefined;
	const operation = withProviderDeadline(Date.now() + 25, (input) => {
		signal = input;
		return late.promise;
	});
	await expect(operation).rejects.toMatchObject({ name: "TimeoutError" });
	expect(signal?.aborted).toBe(true);
	late.resolve("late reply");
	await expect(operation).rejects.toMatchObject({ name: "TimeoutError" });
});

it("avoids idle recovery checks and coalesces concurrent reads of an overdue job", async () => {
	await runInDurableObject(env.USER_PLANNER.getByName(crypto.randomUUID()), async (_, ctx) => {
		const f = fixture(ctx.storage, 1, { classify: async () => [] });
		const check = vi.fn(async () => {});
		const summaries = new TaskSummaries(f.plugins, check);
		const [id] = f.ids;
		f.jobs.enqueue(id, Date.now() + 60_000);
		await summaries.read([id]);
		expect(check).not.toHaveBeenCalled();
		f.jobs.enqueue(id, Date.now() - 300_000);
		await Promise.all([summaries.read([id]), summaries.read([id])]);
		expect(check).toHaveBeenCalledTimes(1);
		f.jobs.cancelClassification(id);
		expect((await summaries.read([id]))[0].classification).toBe("idle");
		expect(check).toHaveBeenCalledTimes(1);
	});
});

it("bounds work per alarm and leaves excess backlog due", async () => {
	await runInDurableObject(env.USER_PLANNER.getByName(crypto.randomUUID()), async (_, ctx) => {
		const f = fixture(ctx.storage, 24, {
			classify: async (inputs) =>
				inputs.map(({ taskId }) => ({ taskId, scores: { "nutrition.meal": 0 } })),
		});
		await f.run();
		expect(f.saved()).toEqual(f.ids.slice(0, 16));
		expect(f.jobs.nextDue()).toBe(1000);
		await f.run();
		expect(f.saved()).toEqual(f.ids);
		expect(f.jobs.nextDue()).toBeNull();
	});
});

it("a late success cannot publish after a non-cooperative inference timed out and a retry won", async () => {
	await runInDurableObject(env.USER_PLANNER.getByName(crypto.randomUUID()), async (_, ctx) => {
		const late = Promise.withResolvers<void>();
		let calls = 0;
		const f = fixture(ctx.storage, 1, {
			async classify([{ taskId }]) {
				if (++calls === 1) {
					await late.promise;
					return [{ taskId, scores: { "nutrition.meal": 1 } }];
				}
				return [{ taskId, scores: { "nutrition.meal": 0 } }];
			},
		});
		const [id] = f.ids;
		const claim = f.jobs.claimDue.bind(f.jobs);
		const shortened = vi
			.spyOn(f.jobs, "claimDue")
			.mockImplementation((now, limit, _leaseUntil, max, extra) =>
				claim(now, limit, Date.now() + 35, max, extra),
			);
		try {
			await f.run();
			expect(f.saved()).toEqual([]);
			expect(f.jobs.classification(id)).toBe("pending");
			shortened.mockRestore();
			ctx.storage.sql.exec("UPDATE task_classification SET due=1000 WHERE taskId=?", id);
			await f.run();
			late.resolve();
			await scheduler.wait(1);
			expect(f.saved()).toEqual([id]);
			expect(f.jobs.subtypes(id, "Dinner")).toEqual([]);
			expect(f.jobs.nextDue()).toBeNull();
		} finally {
			late.resolve();
			shortened.mockRestore();
		}
	});
});

it("settles an exhausted provider failure when its last candidate was disabled during inference", async () => {
	await runInDurableObject(env.USER_PLANNER.getByName(crypto.randomUUID()), async (_, ctx) => {
		const f = fixture(ctx.storage, 1, {
			async classify() {
				f.plugins.setEnabled("nutrition", false);
				throw Error("Provider unavailable");
			},
		});
		ctx.storage.sql.exec("UPDATE task_classification SET attempts=2 WHERE taskId=?", f.ids[0]);
		await f.run();
		expect(f.jobs.classification(f.ids[0])).toBe("idle");
		expect(f.jobs.nextDue()).toBeNull();
	});
});

it("records the three-job dispatch trace for Everystate from SQLite and provider entry", async () => {
	await runInDurableObject(env.USER_PLANNER.getByName(crypto.randomUUID()), async (_, ctx) => {
		const gates = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
		const entered = new Set<string>();
		const f = fixture(
			ctx.storage,
			3,
			{
				async classify([{ taskId }]) {
					entered.add(taskId);
					await gates[f.ids.indexOf(taskId)].promise;
					return [{ taskId, scores: { "nutrition.meal": 0 } }];
				},
			},
			2,
		);
		function observe() {
			const saved = new Set(f.saved());
			const leased = new Set(
				ctx.storage.sql
					.exec<{ taskId: string }>("SELECT taskId FROM task_classification WHERE attempts > 0")
					.toArray()
					.map((row) => row.taskId),
			);
			const phase = f.ids.map((id) =>
				saved.has(id) ? "saved" : entered.has(id) ? "sent" : leased.has(id) ? "leased" : "due",
			);
			console.log("classification-trace", JSON.stringify({ state: { fault: "held", phase } }));
			return phase;
		}
		observe();
		const run = f.run();
		try {
			await expect.poll(() => entered.size).toBe(2);
			observe();
			gates[1].resolve();
			await expect.poll(() => entered.size).toBe(3);
			observe();
			gates[2].resolve();
			await expect.poll(() => f.saved().length).toBe(2);
			expect(observe()).toEqual(["sent", "saved", "saved"]);
		} finally {
			for (const gate of gates) gate.resolve();
			await run;
		}
	});
});

it("uses the due index for a partial wave of tied deadlines without sorting the backlog", async () => {
	await runInDurableObject(env.USER_PLANNER.getByName(crypto.randomUUID()), (_, ctx) => {
		const f = fixture(ctx.storage, 24, { classify: async () => [] });
		const sql = ctx.storage.sql;
		const queries = vi.spyOn(sql, "exec");
		try {
			f.db.transaction(() => f.jobs.claimDue(1000, 2, Date.now() + 60_000, 3, 2));
			const select = queries.mock.calls.find(([query]) =>
				/^select .*from "task_classification"/i.test(query),
			);
			expect(select).toBeDefined();
			const [query, ...params] = select!;
			const plan = sql
				.exec<{ detail: string }>("EXPLAIN QUERY PLAN " + query, ...params)
				.toArray()
				.map((row) => row.detail)
				.join(" ");
			expect(plan).toContain("task_classification_due");
			expect(plan).not.toContain("TEMP B-TREE");
		} finally {
			queries.mockRestore();
		}
	});
});
