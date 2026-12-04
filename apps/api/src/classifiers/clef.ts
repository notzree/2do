import { z } from "zod";
import { runJsonModel, type PlannerAiBinding } from "../workers-ai.ts";
import type { ClassificationInput, CoreClassifier } from "../interfaces/core-classifier.ts";

import type {PlanningIntent} from "../extractors/clairic.ts";
const planningQuestions:Record<PlanningIntent,string>={
  dependency:"Does this work explicitly depend on finishing or attending another named task or event? Exclude instructions that only specify a date or a clock time.",
  deadline:"Does this item have an explicit submission deadline or a time by which work must finish? The last date in a recurrence (every Tuesday until December 15), an event end, and a reminder offset are not deadlines.",
  repeat:"Does this item explicitly repeat on a calendar cadence or after completion? An ordinary one-off date is insufficient.",
  alert:"Does the author ask for a notification or reminder about this item at a stated time or offset?",
  backlog:"Does the author explicitly want to defer this to a backlog or someday without assigning a work date?",
  meeting:"Is this a real meeting or appointment that supplies a venue or video link? Exclude tasks about buying or finding a venue.",
  study:"Is this a study session, exam preparation, or coursework practice? Exclude professional work and reminders about a class.",
};
const model = "@cf/cloudflare/clef-flash";
const maxQuestions = 64;
const scores = z.object({
	answers: z.record(z.string(), z.object({ noul: z.number().min(0).max(1) })),
});

type DecisionRequest = {
	model: "clef-flash";
	state: string;
	questions: Record<string, { type: "noul"; instructions: string }>;
};

export class ClefClassifier implements CoreClassifier {
	private readonly run: (input: DecisionRequest, signal?: AbortSignal) => Promise<unknown>;

	constructor(run: (input: DecisionRequest, signal?: AbortSignal) => Promise<unknown>) {
		this.run = run;
	}

	static using(ai: PlannerAiBinding) {
		return new ClefClassifier((input, signal) => runJsonModel(ai, model, input, signal));
	}

  async planningIntents(title:string,signal:AbortSignal):Promise<PlanningIntent[]>{
    const candidates=Object.entries(planningQuestions).map(([typeId,instructions])=>({typeId,instructions}));
    const result=await this.classifyInput({id:"capture",kind:"task",rawInput:title,candidates},signal);
    return (Object.keys(planningQuestions) as PlanningIntent[]).filter(key=>result.scores[key]>0.5);
  }

	async classify(inputs: readonly ClassificationInput[], signal?: AbortSignal) {
		const attempts = await Promise.allSettled(
			inputs.map((input) => this.classifyInput(input, signal)),
		);
		const completed = attempts.flatMap((attempt) =>
			attempt.status === "fulfilled" ? [attempt.value] : [],
		);
		if (completed.length === 0 && attempts[0]?.status === "rejected") throw attempts[0].reason;
		if (completed.length < inputs.length) {
			// An omitted task is retried by its own queue job.
			console.warn(
				JSON.stringify({
					event: "task_classification_provider_error",
					count: inputs.length - completed.length,
				}),
			);
		}
		return completed;
	}

	private async classifyInput(
		{ id, rawInput, candidates }: ClassificationInput,
		signal?: AbortSignal,
	) {
		const result: Record<string, number> = {};
		for (let start = 0; start < candidates.length; start += maxQuestions) {
			signal?.throwIfAborted();
			const chunk = candidates.slice(start, start + maxQuestions);
			const questions: DecisionRequest["questions"] = Object.fromEntries(
				chunk.map(({ instructions }, i) => ["q" + i, { type: "noul", instructions }]),
			);
			const { answers } = scores.parse(
				await this.run({ model: "clef-flash", state: rawInput, questions }, signal),
			);
			for (const [i, candidate] of chunk.entries()) {
				const answer = answers["q" + i];
				if (!answer) throw new Error("Clef omitted a task classification answer");
				result[candidate.typeId] = answer.noul;
			}
		}
		return { id, scores: result };
	}
}
