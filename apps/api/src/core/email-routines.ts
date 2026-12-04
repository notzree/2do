import { Temporal } from "@js-temporal/polyfill";
import type { EmailRuleCandidate, EmailRuleMatch } from "../interfaces/incoming-email.ts";
import type { GmailRoutineEvidence } from "../interfaces/gmail-routine.ts";
import type { CommitTaskWrite } from "../interfaces/database.ts";
import { digestUuid, stableInboxKey } from "./agent-keys.ts";
import { afterQuiet, type PlannerReminders } from "./reminders.ts";

// Compatibility for explicit recipes saved before conversational handling memory.
// New standing instructions run directly at email intake.
export class EmailRoutines {
  constructor(
    private readonly reminders: PlannerReminders,
    private readonly kv: DurableObjectStorage["kv"],
  ) {}

  gmailRules(receivedAt: number): EmailRuleCandidate[] {
    if (this.reminders.settings().paused) return [];
    return this.reminders.runs
      .subscriptions("email.received", receivedAt)
      .flatMap(({ id, generation, rule }) =>
        rule.trigger.kind === "gmail"
          ? [
              {
                id,
                generation,
                condition: rule.trigger.condition,
                matchBy: rule.trigger.matchBy ?? "meaning",
              },
            ]
          : [],
      );
  }

  async queue(
    matches: EmailRuleMatch[],
    mail: Omit<GmailRoutineEvidence, "quote" | "action">,
    commit: CommitTaskWrite,
  ) {
    const runs = await Promise.all(
      matches.map(async (match) => ({
        match,
        id: digestUuid(await stableInboxKey(["gmail-routine", match.id, mail.messageId])),
      })),
    );
    return commit(() => {
      const settings = this.reminders.settings();
      if (
        settings.paused ||
        this.kv.get("gmail-analysis-start") !== mail.since ||
        mail.receivedAt < mail.since
      )
        return false;
      const rules = this.reminders.runs.subscriptions("email.received", mail.receivedAt);
      const due = afterQuiet(Date.now(), settings);
      const day = Temporal.Instant.fromEpochMilliseconds(mail.receivedAt)
        .toZonedDateTimeISO(settings.timeZone)
        .toPlainDate()
        .toString();
      let accepted = false;
      for (const { id, match } of runs) {
        const rule = rules.find(
          (r) => r.id === match.id && r.generation === match.generation,
        )?.rule;
        if (rule?.trigger.kind !== "gmail") continue;
        const payload: GmailRoutineEvidence = {
          ...mail,
          quote: match.quote,
          action: rule.trigger.action,
          ruleTitle: rule.title,
        };
        this.reminders.runs.enqueueSubscription(
          id,
          match.id,
          payload,
          due,
          due + 86_400_000,
          day,
          settings.timeZone,
        );
        accepted = true;
      }
      return accepted;
    });
  }

  live(id: string) {
    if (this.reminders.settings().paused) return;
    const event = this.reminders.runs.admitted(id, Date.now());
    if (event?.kind !== "email.received" || !event.data) return;
    const mail = JSON.parse(event.data) as GmailRoutineEvidence;
    if (this.kv.get("gmail-analysis-start") === mail.since) return mail;
  }
}
