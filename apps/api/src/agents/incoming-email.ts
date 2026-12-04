import type { RoutineSource } from "../interfaces/agent-events.ts";
import type {
  IncomingEmail,
  EmailReadPart,
  EmailReadResult,
  EmailRuleCandidate,
  EmailRuleMatch,
} from "../interfaces/incoming-email.ts";
import {
  applyEmailMemory,
  subjectRuleMatches,
  triageMail,
  type MailDecision,
} from "./email-triage.ts";
import {
  runEmailPipeline,
  type EmailPipelineDependencies,
} from "./email-pipeline.ts";
import type { PlannerAiBinding } from "../workers-ai.ts";

type Delivery = {
  active: () => boolean;
  readBody?: () => Promise<string | null>;
  publishMatches: (matches: EmailRuleMatch[]) => Promise<boolean>;
};

// OAuth, Gmail labels, history IDs and source links belong to the connector.
// This handler decides how to respond to an already eligible email.
export async function decideIncomingEmail(
  ai: PlannerAiBinding,
  email: IncomingEmail,
  context: unknown,
  instructions: string,
  existing: EmailRuleCandidate[],
  delivery: Delivery,
  pipeline?: EmailPipelineDependencies,
): Promise<(MailDecision & { matches: EmailRuleMatch[] }) | undefined> {
  if (pipeline?.classifier) {
    return runEmailPipeline(
      ai,
      email,
      (context && typeof context === "object" ? context : {}) as Record<string, unknown>,
      instructions,
      existing,
      delivery,
      pipeline,
    );
  }

  let message = email;
  let ineligible = false;
  async function readMore() {
    if (message.text !== undefined || !delivery.readBody || !delivery.active()) return false;
    const text = await delivery.readBody();
    if (text === null) {
      ineligible = true;
      return false;
    }
    message = { ...message, text };
    return delivery.active();
  }
  if (!delivery.active()) return;
  if (instructions) {
    let decision = await applyEmailMemory(ai, message, context, instructions);
    if (decision?.needsBody && (await readMore()))
      decision = await applyEmailMemory(ai, message, context, instructions);
    if (ineligible || !delivery.active()) return;
    if (decision) return { ...decision, matches: [] };
  }

  const literal = subjectRuleMatches(message, existing);
  const handled = literal.length > 0 && (await delivery.publishMatches(literal));
  const semantic = existing.filter((rule) => rule.matchBy !== "subject");
  if (!delivery.active() || (handled && !semantic.length)) return;
  let decision = await triageMail(ai, message, context, semantic, handled);
  if (decision.needsBody && (await readMore()))
    decision = await triageMail(ai, message, context, semantic, handled);
  return ineligible || !delivery.active() ? undefined : decision;
}

type MailArrival = import("../core/mail-attention.ts").MailArrival;
export type EmailRun = {
  read: (part: EmailReadPart) => Promise<EmailReadResult | null>;
  live: () => boolean;
  context: (thread: string, at: number, email?: IncomingEmail) => {
    rules: EmailRuleCandidate[];
    pipeline?: EmailPipelineDependencies;
    [key: string]: unknown;
  };
  publish: (mail: MailArrival) => Promise<boolean | void>;
  saved?: MailArrival;
  checkpoint: (mail: MailArrival) => Promise<unknown>;
  since: number;
  provider: string;
};

export async function runIncomingEmail(ai: PlannerAiBinding, instructions: string, run: EmailRun) {
  if (run.saved) {
    if ((await run.read("eligible")) && run.live()) await run.publish(run.saved);
    return;
  }
  const input = await run.read("excerpt");
  if (!input || typeof input.value !== "object" || input.value.receivedAt < run.since) return;
  const email = { ...input.value, provider: run.provider };
  const arrival = {
    provider: run.provider,
    id: input.id,
    thread: input.thread,
    source: input.source,
    since: run.since,
    receivedAt: email.receivedAt,
    subject: email.subject,
    sender: email.sender,
    rfcMessageId: email.rfcMessageId,
    icalUid: email.icalUid,
  };
  const { rules, pipeline, ...context } = run.context(input.thread, email.receivedAt, email);
  const decision = await decideIncomingEmail(
    ai,
    email,
    context,
    instructions,
    rules,
    {
      active: run.live,
      readBody: async () => {
        const full = await run.read("body");
        if (!full) return null;
        return typeof full.value === "string" ? full.value : "";
      },
      publishMatches: async (matches) =>
        (await run.publish({
          ...arrival,
          matches,
          decision: {
            mode: "quiet",
            needsBody: false,
            actions: [],
            evidence: "",
            summary: "",
          },
        })) === true,
    },
    pipeline,
  );
  if (!run.live()) throw new Error("Email run interrupted.");
  if (!decision || decision.needsBody || (decision.mode === "quiet" && !decision.matches.length))
    return;
  if (!(await run.read("eligible")) || !run.live()) return;
  const { matches, ...triage } = decision;
  const result = { ...arrival, matches, decision: triage };
  await run.checkpoint(result);
  if (run.live()) await run.publish(result);
}

/** Reused by connectors that supply the same incoming-email event. */
export function incomingEmailSource(options: {
  authorized: RoutineSource["authorized"];
  ai?: PlannerAiBinding;
  read: (reference: string, part: EmailReadPart, epoch: number) => Promise<EmailReadResult | null>;
  context: EmailRun["context"];
  publish: (mail: MailArrival, active: () => boolean) => Promise<boolean | void>;
}): RoutineSource {
  return {
    kind: "email.received",
    authorized: options.authorized,
    async execute(run) {
      const { data: reference, epoch } = run.event;
      if (!options.ai || !reference || epoch === undefined)
        throw new Error("Email triage is unavailable.");
      await runIncomingEmail(options.ai, run.instructions, {
        read: (part) => options.read(reference, part, epoch),
        live: run.active,
        context: options.context,
        publish: (mail) => options.publish(mail, run.active),
        saved: run.saved ? (JSON.parse(run.saved) as MailArrival) : undefined,
        checkpoint: (mail) => run.checkpoint(JSON.stringify(mail)),
        since: epoch,
        provider: run.event.source!,
      });
    },
  };
}
