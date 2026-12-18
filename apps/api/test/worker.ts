// The Worker under test mounts the app's Durable Objects directly, without Flue's build output.
import { WorkersAiError } from "../src/workers-ai.ts";
import { UserPlanner as Planner } from "../src/user-planner.ts";
import type { EffectHandler } from "../src/interfaces/plugin-workflows.ts";
import type { CoreClassifier } from "../src/interfaces/core-classifier.ts";

export class UserPlanner extends Planner {
  protected override createRoutineSources() {
    const sources = super.createRoutineSources();
    sources.set("fixture-second-mailbox", {
      kind:"email.received", authorized: epoch => epoch === 1,
      execute: async ({id,instructions}) => {
        const key = "test:run/" + id;
        const count = this.ctx.storage.kv.get<{count:number}>(key)?.count ?? 0;
        this.ctx.storage.kv.put(key, {count:count + 1, instructions});
      },
    });
    return sources;
  }
	protected override createExtractor(): import("../src/extractors/clairic.ts").TitleExtractor | undefined {
		const kv = this.ctx.storage.kv;
    if (kv.get("test:routed")) return Object.assign(
      async () => ({}),
      { planningIntents: async (): Promise<never[]> => { throw new Error("Duplicate routing call"); } },
    );
		if (!kv.get("test:title-extractor") && !kv.get("test:task-time")) return;
		return async (title, fields, signal, referenceDate) => {
			if (fields.some((field) => field.path === "scheduled_date")) {
				kv.put("test:timing-input", { title, fields, referenceDate });
				const taskTitle = title.split("\n\nCalendar reference: ")[0].slice("Task title: ".length);
				const timing = kv.get<Record<string, Record<string, number | string>>>("test:task-time")?.[taskTitle] ?? {};
				const extra = fields.filter(f => f.path.startsWith("subtype_"));
				if (extra.length) {
					kv.put("test:extraction-input", { title: taskTitle, fields });
					while (kv.get("test:title-extractor") === "hold") await scheduler.wait(10, { signal });
				}
				return {...timing, ...Object.fromEntries(extra.filter(f => f.instructions.includes("Foods or dishes")).map(f => [f.path, ["salmon","rice"]]))};
			}
			if (fields.some(f => f.path === "parent" || f.path === "children"))
				return kv.get<Record<string, string | string[]>>("test:outline") ?? {};
			kv.put("test:extraction-input", { title, fields });
			while (kv.get("test:title-extractor") === "hold") await scheduler.wait(10, { signal });
			return kv.get<Record<string, string | number | string[]>>("test:goal-values") ?? { foods: ["salmon", "rice"] };
		};
	}
	protected override createEffects(): ReadonlyMap<string, EffectHandler> {
		const kv = this.ctx.storage.kv;
		if (!kv.get("test:meal-effects")) return super.createEffects();
		return new Map([["nutrition.estimate", async (input, signal) => {
			kv.put("test:estimate-calls", (kv.get<number>("test:estimate-calls") ?? 0) + 1);
			kv.put("test:estimate-input", input);
			while (kv.get("test:estimator") === "hold") await scheduler.wait(10, { signal });
			if (kv.get("test:estimator") === "fail") throw new Error("Estimator unavailable");
			return { calories: 408, proteinGrams: 24, carbohydrateGrams: 45, fatGrams: 14 };
		}]]);
	}

	protected override createClassifier(): CoreClassifier | undefined {
		if (this.ctx.storage.kv.get("test:no-classifier")) return;
		return {
			classify: async (inputs, signal) => {
				// Integration tests can hold or fail the provider in one isolated planner.
				const kv = this.ctx.storage.kv;
				if (kv.get("test:provider")) {
					kv.put("test:calls", (kv.get<number>("test:calls") ?? 0) + 1);
					while (kv.get("test:provider") === "hold") await scheduler.wait(10, { signal });
					if (kv.get("test:provider") === "quota") throw new WorkersAiError("test", 429, '{"internalCode":4006}');
          if (kv.get("test:provider") === "fail") throw new Error("Test provider unavailable");
				}
				const forcedType = kv.get<string>("test:winning-subtype");
				if (kv.get("test:trace-classifier")) kv.put("test:classification-input", inputs);
				return inputs.map(({ id, rawInput, candidates }) => ({
					id,
					scores: Object.fromEntries(
						candidates.map(({ typeId }) => [
							typeId,
							(forcedType ? typeId === forcedType : rawInput.includes("Get dinner at Nuri Village")) ? 0.99 : 0.1,
						]),
					),
				}));
			},
		};
	}
}

export { default } from "../src/app.ts";

export { GoogleConnection, GmailDirectory } from "../src/connectors/connection.ts";
