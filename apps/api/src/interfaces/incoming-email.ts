/** Provider-normalized input. Authentication, labels, cursors, and lazy body reads belong to the source. */
export type IncomingEmail = {
  subject: string;
  provider?: string;
  sender?: string;
  snippet: string;
  text?: string;
  receivedAt: number;
  labels?: string[];
  rfcMessageId?: string;
  inReplyTo?: string;
  references?: string[];
  icalUid?: string;
  isCalendarInvite?: boolean;
};
export type EmailReadPart = "excerpt" | "body" | "eligible";
export type EmailReadResult = {
  value: IncomingEmail | string | boolean;
  id: string;
  thread: string;
  source: string;
};

export type EmailRuleCandidate = {
  id: string;
  generation: string;
  condition: string;
  matchBy?: "meaning" | "subject";
};
export type EmailRuleMatch = Omit<EmailRuleCandidate, "condition"> & { quote: string };
