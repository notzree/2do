import {
	env,
	evictDurableObject,
	runDurableObjectAlarm,
	runInDurableObject,
} from "cloudflare:test";
import { expect, it, vi } from "vite-plus/test";
import { Carryover } from "../src/core/carryover.ts";
import { task } from "../src/interfaces/plan.ts";
import { taskDetails } from "../src/interfaces/task-plugins.ts";
import { ClefClassifier } from "../src/classifiers/clef.ts";

const dinner = "Get dinner at Nuri Village";
async function fixture(mode: "hold" | "pass" | "fail") {
	const stub = env.USER_PLANNER.getByName(crypto.randomUUID());
	const id = crypto.randomUUID(),
		path = "tasks/" + id;
	const call = (path: string, method = "GET", body?: object) =>
		stub.fetch("https://planner.test/api/" + path, {
			method,
			...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
		});
	const provider = (mode: string) =>
		runInDurableObject(stub, (_, state) => {
			state.storage.kv.put("test:provider", mode);
		});
	await provider(mode);
	const enable = (enabled: boolean) => call("task-plugins/nutrition", "PUT", { enabled });
	const capture = () =>
		call("days/2026-11-24", "PUT", {
			version: 1,
			revision: 0,
			doc: { type: "doc", content: [{ type: "taskRef", attrs: { id } }] },
			newTasks: [{ id, title: dinner, rawInput: dinner }],
		});
	const read = async () => taskDetails.parse(await (await call(path + "/details")).json());
	const stats = () =>
		runInDurableObject(stub, async (_, ctx) => ({
			job: ctx.storage.sql
				.exec<{ due: number | null; attempts: number; token: string }>(
					"SELECT due, attempts, token FROM task_classification WHERE taskId=?",
					id,
				)
				.toArray()[0],
			calls: ctx.storage.kv.get<number>("test:calls") ?? 0,
			alarm: await ctx.storage.getAlarm(),
		}));
	// Stage a queued job far in the future, so the test controls delivery and lease expiry.
	const stage = async (due: number, attempts = 0) => {
		await runInDurableObject(stub, async (_, ctx) => {
			ctx.storage.sql.exec(
				"INSERT INTO task_classification (taskId,token,due,attempts) VALUES (?,?,?,?) ON CONFLICT(taskId) DO UPDATE SET due=excluded.due, attempts=excluded.attempts",
				id,
				crypto.randomUUID(),
				due,
				attempts,
			);
			await ctx.storage.setAlarm(due);
		});
	};
	const deliver = async () => {
		await runInDurableObject(stub, async (_, ctx) => {
			ctx.storage.sql.exec(
				"UPDATE task_classification SET due=0 WHERE taskId=? AND due IS NOT NULL",
				id,
			);
			await ctx.storage.setAlarm(Date.now() + 120_000);
		});
		expect(await runDurableObjectAlarm(stub)).toBe(true);
	};
	return { stub, id, path, call, enable, capture, read, stats, stage, deliver, provider };
}

it("delivers captured notebook work after the HTTP response and permits writes while inference is held", async () => {
	const f = await fixture("hold");
	await (await f.enable(true)).json();
	const saved = await f.capture();
	expect(saved.status).toBe(200);
	expect(await saved.json()).toMatchObject({ revision: 1 });
	try {
		// Close both HTTP responses and leave the planner alone across its one-second batch window.
		// Only workerd delivers the alarm; observing its call counter cannot start the provider.
		await scheduler.wait(1250);
		await expect.poll(async () => (await f.stats()).calls, { timeout: 6000 }).toBe(1);
		const inflight = await f.stats();
		expect(inflight.job?.attempts).toBe(1);
		expect(inflight.alarm).toBe(inflight.job?.due);
		const current = await f.read();
		expect(current).toMatchObject({ classification: "pending", subtypes: [] });
		expect(
			(await f.call(f.path, "PATCH", { revision: current.task.revision, completed: true })).status,
		).toBe(200);
		expect(
			(await f.call(f.path + "/subtypes/nutrition.meal", "PUT", { revision: null, data: null }))
				.status,
		).toBe(200);
	} finally {
		await f.provider("pass");
	}
	await expect.poll(async () => (await f.read()).classification, { timeout: 6000 }).toBe("idle");
	expect(await f.read()).toMatchObject({
		task: { completed: true },
		subtypes: [{ source: "manual", data: null }],
	});
	expect(await f.stats()).toMatchObject({ alarm: null, calls: 1 });
});

it("keeps an existing wake on cold start and recovers a missing wake from durable jobs", async () => {
	const f = await fixture("pass");
	const created = await f.call("tasks", "POST", { id: f.id, title: dinner });
	expect(created.status).toBe(201);
	// Consume each response before eviction so its stream no longer holds the object active.
	await created.arrayBuffer();
	const enabled = await f.enable(true);
	expect(enabled.status).toBe(200);
	await enabled.arrayBuffer();
	const due = Date.now() + 600_000,
		existing = due + 60_000;
	await f.stage(due, 1);
	await runInDurableObject(f.stub, async (_, ctx) => {
		await ctx.storage.setAlarm(existing);
	});
	await evictDurableObject(f.stub);
	expect(await f.stats()).toMatchObject({ job: { due, attempts: 1 }, alarm: existing, calls: 0 });
	const { task } = await f.read();
	const updated = await f.call(f.path, "PATCH", { revision: task.revision, completed: true });
	expect(updated.status).toBe(200);
	await updated.arrayBuffer();
	expect((await f.stats()).alarm).toBe(existing);
	await runInDurableObject(f.stub, async (_, ctx) => {
		await ctx.storage.deleteAlarm();
	});
	await evictDurableObject(f.stub);
	expect(await f.stats()).toMatchObject({ job: { due, attempts: 1 }, alarm: due });
	await f.deliver();
	expect(await f.read()).toMatchObject({
		classification: "idle",
		subtypes: [{ typeId: "nutrition.meal", source: "automatic" }],
	});
	expect(await f.stats()).toMatchObject({ calls: 1, alarm: null });
}, 10_000);

it.each(["cold start", "new capture"])(
	"recovers overdue, unattempted classification behind a later reminder on %s",
	async (trigger) => {
		const f = await fixture("pass");
		await (await f.call("tasks", "POST", { id: f.id, title: dinner })).arrayBuffer();
		await (await f.enable(true)).arrayBuffer();
		const later = Date.now() + 8 * 60 * 60_000;
		const reminder = await f.call("reminders/" + crypto.randomUUID(), "PUT", {
			title: "Later",
			enabled: true,
			trigger: { kind: "at", at: new Date(later).toISOString() },
		});
		expect(reminder.ok).toBe(true);
		await reminder.arrayBuffer();
		// Older deployments could commit the wearable job without moving the reminder's alarm.
		await runInDurableObject(f.stub, (_, ctx) => {
			ctx.storage.sql.exec(
				"INSERT INTO task_classification (taskId,token,due,attempts) VALUES (?,?,?,0)",
				f.id, crypto.randomUUID(), Date.now() - 3_600_000,
			);
		});
		expect((await f.stats()).alarm).toBe(later);
		const ids = [f.id];
		if (trigger === "cold start") {
			await evictDurableObject(f.stub);
			await f.read();
		} else {
			const id = crypto.randomUUID();
			const created = await f.call("tasks", "POST", { id, title: "Lunch at noon" });
			expect(created.status).toBe(201);
			await created.arrayBuffer();
			ids.push(id);
		}
		const results = () => runInDurableObject(f.stub, (_, ctx) =>
			ctx.storage.sql
				.exec<{ taskId: string }>("SELECT taskId FROM task_classification_result ORDER BY taskId")
				.toArray()
				.map((row) => row.taskId),
		);
		await expect.poll(results, { timeout: 5000 }).toEqual(ids.sort());
		expect((await f.stats()).alarm).toBe(later);
	}, 10_000,
);

it("preserves an imminent retry for an overdue job on cold start", async () => {
	const f = await fixture("pass");
	await (await f.call("tasks", "POST", { id: f.id, title: dinner })).arrayBuffer();
	await (await f.enable(true)).arrayBuffer();
	const retryAt = Date.now() + 60_000;
	await f.stage(retryAt, 1);
	await runInDurableObject(f.stub, (_, ctx) => {
		ctx.storage.sql.exec("UPDATE task_classification SET due=? WHERE taskId=?", Date.now() - 1000, f.id);
	});
	await evictDurableObject(f.stub);
	expect(await f.stats()).toMatchObject({ alarm: retryAt, calls: 0, job: { attempts: 1 } });
});

it("persists retry deadlines and terminal failures, and explicitly retries with a fresh budget", async () => {
	const f = await fixture("fail");
	await f.call("tasks", "POST", { id: f.id, title: dinner });
	await f.enable(true);
	await f.stage(Date.now() + 600_000);
	for (const attempts of [1, 2]) {
		await f.deliver();
		const { job, alarm, calls } = await f.stats();
		expect(job?.attempts).toBe(attempts);
		expect(calls).toBe(attempts);
		expect(alarm).toBe(job?.due);
		expect(alarm).toBeGreaterThan(Date.now());
	}
	await f.deliver();
	expect(await f.read()).toMatchObject({ classification: "failed", subtypes: [] });
	expect(await f.stats()).toMatchObject({ job: { attempts: 3, due: null }, alarm: null, calls: 3 });
	expect(await runDurableObjectAlarm(f.stub)).toBe(false);
	await f.provider("pass");
	expect((await f.call(f.path + "/classify", "POST")).status).toBe(202);
	await expect.poll(async () => (await f.read()).classification, { timeout: 6000 }).toBe("idle");
	expect(await f.read()).toMatchObject({
		subtypes: [{ typeId: "nutrition.meal", source: "automatic" }],
	});
	expect(await f.stats()).toMatchObject({ calls: 4, alarm: null });
});

it("evaluates a reinstalled subtype against its fresh epoch after an in-flight result", async () => {
	const f = await fixture("hold");
	await (await f.call("tasks", "POST", { id: f.id, title: dinner })).json();
	await (await f.enable(true)).json();
	await f.stage(Date.now() + 600_000);
	const first = f.deliver();
	try {
		await expect.poll(async () => (await f.stats()).calls).toBe(1);
		await (await f.enable(false)).json();
		await (await f.enable(true)).json();
	} finally {
		await f.provider("pass");
		await first;
	}
	await expect.poll(async () => (await f.stats()).calls, { timeout: 6000 }).toBe(2);
	await expect.poll(async () => (await f.read()).classification).toBe("idle");
	expect((await f.read()).lastClassification?.matched).toEqual(["nutrition.meal"]);
});

it("rejects an old provider response after deleting and recreating the same ID and title", async () => {
	const f = await fixture("hold");
	await (await f.call("tasks", "POST", { id: f.id, title: dinner })).json();
	await (await f.enable(true)).json();
	await f.stage(Date.now() + 600000);
	const delivery = f.deliver();
	let token: string;
	try {
		await expect.poll(async () => (await f.stats()).calls).toBe(1);
		const old = (await f.stats()).job!.token;
		await f.call(f.path, "DELETE");
		await f.enable(false);
		const newTask = await f.call("tasks", "POST", { id: f.id, title: dinner });
		expect(task.parse(await newTask.json()).id).toBe(f.id);
		await f.enable(true);
		await f.stage(Date.now() + 600000);
		token = (await f.stats()).job!.token;
		expect(token).not.toBe(old);
	} finally {
		await f.provider("pass");
		await delivery;
	}
	expect(await f.stats()).toMatchObject({ job: { token, attempts: 0 }, calls: 1 });
	expect(await f.read()).toMatchObject({ classification: "pending", subtypes: [] });
	expect((await f.read()).lastClassification).toBeUndefined();
	await f.deliver();
	expect(await f.stats()).toMatchObject({ calls: 2, alarm: null });
});

it("fences an expired lease by attempt and marks an exhausted lost attempt failed", async () => {
	const f = await fixture("hold");
	await (await f.call("tasks", "POST", { id: f.id, title: dinner })).json();
	await (await f.enable(true)).json();
	await f.stage(Date.now() + 600000);
	const delivery = f.deliver();
	const nextLease = Date.now() + 600000;
	try {
		await expect.poll(async () => (await f.stats()).calls).toBe(1);
		// A recovered attempt has the same generation but a later attempt number.
		await f.stage(nextLease, 2);
	} finally {
		await f.provider("pass");
		await delivery;
	}
	expect(await f.read()).toMatchObject({ classification: "pending", subtypes: [] });
	expect(await f.stats()).toMatchObject({
		calls: 1,
		alarm: nextLease,
		job: { attempts: 2, due: nextLease },
	});
	await f.stage(nextLease, 3);
	await f.deliver();
	expect(await f.read()).toMatchObject({ classification: "failed", subtypes: [] });
	expect(await f.stats()).toMatchObject({ calls: 1, alarm: null });
});

it("rolls back SQL changes when scheduling the capture or recovery alarm fails", async () => {
	const f = await fixture("pass");
	await f.enable(true);
	async function failSetAlarm(phase: "capture" | "claim") {
		await runInDurableObject(f.stub, async (instance, ctx) => {
			const original = ctx.storage.transaction.bind(ctx.storage);
			const storage = vi.spyOn(ctx.storage, "transaction").mockImplementation((work) =>
				original(async (txn) => {
					const set = vi
						.spyOn(txn, "setAlarm")
						.mockRejectedValue(new Error("simulated alarm write failure"));
					try {
						return await work(txn);
					} finally {
						set.mockRestore();
					}
				}),
			);
			try {
				if (phase === "capture") {
					const r = await instance.fetch(
						new Request("https://test/api/tasks", {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ id: f.id, title: dinner }),
						}),
					);
					expect(r.status).toBe(500);
				} else await expect(instance.alarm!()).rejects.toThrow("simulated alarm write failure");
			} finally {
				storage.mockRestore();
			}
		});
	}
	await failSetAlarm("capture");
	expect((await f.call(f.path)).status).toBe(404);
	expect(await f.stats()).toMatchObject({ calls: 0, alarm: null });
	await f.enable(false);
	await f.call("tasks", "POST", { id: f.id, title: dinner });
	await f.enable(true);
	const priorWake = Date.now() + 600000;
	await f.stage(priorWake);
	await runInDurableObject(f.stub, (_, ctx) => {
		ctx.storage.sql.exec("UPDATE task_classification SET due=0 WHERE taskId=?", f.id);
	});
	await failSetAlarm("claim");
	expect(await f.stats()).toMatchObject({
		calls: 0,
		alarm: priorWake,
		job: { due: 0, attempts: 0 },
	});
	await f.deliver();
	expect((await f.read()).classification).toBe("idle");
});

it("passes the attempt deadline to each Clef call and skips later chunks after abort", async () => {
	const controller = new AbortController();
	let calls = 0;
	const classifier = new ClefClassifier(async ({ questions }, signal) => {
		expect(signal).toBe(controller.signal);
		calls++;
		controller.abort();
		return {
			answers: Object.fromEntries(Object.keys(questions).map((key) => [key, { noul: 0.9 }])),
		};
	});
	const candidates = Array.from({ length: 65 }, (_, i) => ({
		typeId: "example." + i,
		instructions: "Match",
	}));
	await expect(
		classifier.classify([{ id: "one", kind: "task", rawInput: "Sample", candidates }], controller.signal),
	).rejects.toThrow();
	expect(calls).toBe(1);
});

it("recovers a missing alarm in a warm planner on an existing summary request", async () => {
	const f = await fixture("pass");
	await (await f.call("tasks", "POST", { id: f.id, title: dinner })).arrayBuffer();
	await (await f.enable(true)).arrayBuffer();
	await f.stage(Date.now() + 600_000);
	await runInDurableObject(f.stub, async (_, ctx) => {
		ctx.storage.sql.exec("UPDATE task_classification SET due=? WHERE taskId=?", Date.now()-300_000, f.id);
		await ctx.storage.deleteAlarm();
	});
	expect((await f.stats()).alarm).toBeNull();
	const hints = await f.call("tasks/summaries", "POST", { ids: [f.id] });
	expect(hints.ok).toBe(true);
	await hints.arrayBuffer();
	await expect.poll(async () => (await f.read()).classification).toBe("idle");
	expect(await f.stats()).toMatchObject({calls: 1, alarm: null});
});

it("isolates a failing alarm subsystem with backoff without dropping alarms for healthy subsystems", async () => {
	const f = await fixture("pass");
	const later = Date.now() + 60 * 60_000;
	const reminder = await f.call("reminders/" + crypto.randomUUID(), "PUT", {
		title: "Healthy future reminder",
		enabled: true,
		trigger: { kind: "at", at: new Date(later).toISOString() },
	});
	expect(reminder.ok).toBe(true);
	await reminder.arrayBuffer();
	await runInDurableObject(f.stub, async (instance, ctx) => {
		ctx.storage.kv.put("planner:carryover", {
			enabled: true,
			timeZone: "UTC",
			due: Date.now() - 1,
		});
		await ctx.storage.deleteAlarm();
		const carryover = vi.spyOn(Carryover.prototype, "processDue").mockImplementationOnce(() => {
			throw new Error("simulated carryover failure");
		});
		try {
			await instance.alarm!();
		} finally {
			carryover.mockRestore();
		}
		const backoff = ctx.storage.kv.get<Record<string, { attempts: number; until: number }>>("alarm:backoff");
		expect(backoff?.carryover?.attempts).toBe(1);
		expect(backoff?.carryover?.until).toBeGreaterThan(Date.now());
		expect(await ctx.storage.getAlarm()).toBe(backoff?.carryover?.until);

		// Expire the backoff so the next alarm retries carryover and restores the reminder wake.
		ctx.storage.kv.put("alarm:backoff", { carryover: { attempts: 1, until: Date.now() - 1 } });
		await instance.alarm!();
		expect(ctx.storage.kv.get("alarm:backoff")).toBeUndefined();
		expect(await ctx.storage.getAlarm()).toBe(later);
	});
});

it("defers a quota-limited capture, fences new work across restarts and resumes without losing a retry", async () => {
  const f=await fixture("pass");
  await f.provider("quota");
  await (await f.enable(true)).json();
  await (await f.call("tasks","POST",{id:f.id,title:dinner})).json();
  const reset = new Date().setUTCHours(24,0,0,0);
  await expect.poll(async ()=>(await f.read()).classificationResumeAt,{timeout:5000}).toBe(reset);
  expect(await f.stats()).toMatchObject({calls:1,job:{attempts:0,due:reset}});
  await evictDurableObject(f.stub);
  const second=task.parse(await (await f.call("tasks","POST",{title:"Second capture"})).json());
  const summaries=await (await f.call("tasks/summaries","POST",{ids:[f.id,second.id]})).json();
  expect(summaries).toMatchObject([{classificationResumeAt:reset},{classificationResumeAt:reset}]);
  expect((await f.stats()).calls).toBe(1);
  await f.provider("pass");
  await runInDurableObject(f.stub,async (instance,ctx)=>{
    ctx.storage.kv.put("classification:resume-at",Date.now()-1);
    ctx.storage.sql.exec("UPDATE task_classification SET due=0");
    await instance.alarm!();
  });
  expect(await f.read()).toMatchObject({classification:"idle",subtypes:[{typeId:"nutrition.meal"}]});
  expect((await f.stats()).calls).toBe(3);
});
