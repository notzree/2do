import type { RoutineSource } from "../interfaces/agent-events.ts";
import type { MailArrival } from "../core/mail-attention.ts";
import { incomingEmailSource, type EmailRun } from "../agents/incoming-email.ts";
import type { GoogleConnection } from "./connection.ts";
import type { PlannerAiBinding } from "../workers-ai.ts";

type Options = {
  connection: () => DurableObjectStub<GoogleConnection>;
  planner: string;
  ai?: PlannerAiBinding;
  consent: () => number | undefined;
  context: EmailRun["context"];
  publish: (mail: MailArrival, active: () => boolean) => Promise<boolean | void>;
};

export function gmailRoutineSource(options: Options): RoutineSource {
  return incomingEmailSource({
    authorized: (epoch) => options.consent() === epoch,
    ai: options.ai,
    context: options.context,
    publish: options.publish,
    read(reference, part, epoch) {
      const ref = JSON.parse(reference) as { messageId: string; threadId?: string; since: number };
      if (ref.since !== epoch) throw new Error("Gmail consent changed.");
      return options.connection().readArrival(options.planner, ref, part);
    },
  });
}
