import * as v from "valibot";

export type GmailRoutineEvidence = {
  messageId: string;
  thread: string;
  source: string;
  since: number;
  receivedAt: number;
  subject: string;
  quote: string;
  ruleTitle?: string;
  action: "notify" | "notify-fixed" | "propose-task";
};
export const gmailRoutineResult = v.object({
  title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(240)),
  body: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2000)),
  due: v.nullable(v.pipe(v.string(), v.isoDate())),
});
