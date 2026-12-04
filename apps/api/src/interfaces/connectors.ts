import { z } from "zod";
import { fixedSchedule, daySchedule, meetingDetails } from "./plan.ts";

export const gmailTriageFilter = z.enum(["exclude-promotions", "primary", "all-inbox"]);
export type GmailTriageFilter = z.infer<typeof gmailTriageFilter>;
export const defaultGmailTriageFilter: GmailTriageFilter = "exclude-promotions";

export const emailCategory = z.enum(["primary", "updates", "social", "forums", "promotions"]);
export type EmailCategory = z.infer<typeof emailCategory>;
export const emailFilterConfig = z.strictObject({
  categories: z.strictObject({
    primary: z.boolean(),
    updates: z.boolean(),
    social: z.boolean(),
    forums: z.boolean(),
    promotions: z.boolean(),
  }),
  includeLabels: z.array(z.string().trim().min(1).max(128)).max(50).default([]),
  excludeLabels: z.array(z.string().trim().min(1).max(128)).max(50).default([]),
  skipSentBySelf: z.boolean().default(true),
  skipAutomatedBulk: z.boolean().default(true),
});
export type EmailFilterConfig = z.infer<typeof emailFilterConfig>;
export const defaultEmailFilterConfig: EmailFilterConfig = {
  categories: { primary: true, updates: true, social: false, forums: false, promotions: false },
  includeLabels: [],
  excludeLabels: [],
  skipSentBySelf: true,
  skipAutomatedBulk: true,
};
export const gmailLabel = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.enum(["system", "user"]),
});
export type GmailLabel = z.infer<typeof gmailLabel>;

export const mailCapabilities = z.strictObject({
  draft: z.boolean().default(false),
  send: z.boolean().default(false),
});
export type MailCapabilities = z.infer<typeof mailCapabilities>;
export const defaultMailCapabilities: MailCapabilities = { draft: false, send: false };

export const emailComposeInput = z.strictObject({
  to: z.array(z.string().trim().min(1).max(320)).min(1).max(20),
  cc: z.array(z.string().trim().min(1).max(320)).max(20).optional(),
  subject: z.string().trim().min(1).max(240),
  body: z.string().trim().min(1).max(12_000),
  threadId: z.string().trim().min(1).max(200).optional(),
  inReplyTo: z.string().trim().min(1).max(320).optional(),
  references: z.array(z.string().trim().min(1).max(320)).max(20).optional(),
});
export type EmailComposeInput = z.infer<typeof emailComposeInput>;

export function legacyFilterToConfig(filter: GmailTriageFilter): EmailFilterConfig {
  if (filter === "primary") {
    return {
      categories: { primary: true, updates: false, social: false, forums: false, promotions: false },
      includeLabels: [],
      excludeLabels: [],
      skipSentBySelf: true,
      skipAutomatedBulk: true,
    };
  }
  if (filter === "all-inbox") {
    return {
      categories: { primary: true, updates: true, social: true, forums: true, promotions: true },
      includeLabels: [],
      excludeLabels: [],
      skipSentBySelf: true,
      skipAutomatedBulk: true,
    };
  }
  return {
    categories: { primary: true, updates: true, social: true, forums: true, promotions: false },
    includeLabels: [],
    excludeLabels: [],
    skipSentBySelf: true,
    skipAutomatedBulk: true,
  };
}

export function configToLegacyFilter(config: EmailFilterConfig): GmailTriageFilter {
  if (config.categories.promotions) return "all-inbox";
  if (
    config.categories.primary &&
    !config.categories.updates &&
    !config.categories.social &&
    !config.categories.forums
  )
    return "primary";
  return "exclude-promotions";
}

export const connectorKind = z.enum(["gmail", "google-calendar", "google-health"]);
export type ConnectorKind = z.infer<typeof connectorKind>;
export const connectionGuideKind = z.enum([...connectorKind.options, "gmail-agent"]);
export type ConnectionGuideKind = z.infer<typeof connectionGuideKind>;
export const connectorLabels: Record<ConnectorKind, string> = {
  gmail: "Gmail",
  "google-calendar": "Google Calendar",
  "google-health": "Google Health (Fitbit)",
};

export interface RecordedWorkout {
  updatedAt?: string;
  id: string;
  activity: string;
  start: string;
  minutes: number;
  elapsedMinutes: number;
  km: number | null;
  running: boolean;
}

/** UTC start instants covered by a completed recent import (exclusive upper bound). */
export interface WorkoutSweepWindow {
  from: string;
  to: string;
  singlePage: boolean;
  complete: boolean;
}

export interface WorkoutSource {
  workouts(from: string, to: string, page?: string): Promise<{
    workouts: RecordedWorkout[];
    nextPage?: string;
  }>;
}

export const directions = z.strictObject({ importEvents: z.boolean(), exportEvents: z.boolean() });
export type Directions = z.infer<typeof directions>;
export const healthOptions = z.strictObject({
  recovery: z.boolean(), overviewActivity:z.boolean().optional(), chatRecovery: z.boolean(), trackWorkouts: z.boolean(),
});
export type HealthOptions = z.infer<typeof healthOptions>;
export const defaultHealthOptions: HealthOptions = { recovery: false, chatRecovery: false, trackWorkouts: false };
export const recoveryMetric = z.enum(["sleep", "restingHr", "hrv","steps","averageHr"]);
export type RecoveryMetric = z.infer<typeof recoveryMetric>;
export const recoveryReading = z.object({
  metric: recoveryMetric, value: z.number(), median: z.number().nullable(), samples: z.int(), synced: z.number(),
});
export const recoveryDay = z.object({ day: z.iso.date(), readings: z.array(recoveryReading) });
export type RecoveryDay = z.infer<typeof recoveryDay>;
export const recoveryRange = z.object({ from: z.iso.date(), to: z.iso.date() }).refine(
  ({from,to}) => to > from && Date.parse(to) - Date.parse(from) <= 92 * 86400000,
  "Choose a range of one to 92 days.",
);
export const connectorStatus = z.object({
  configured: z.boolean(),
  reconnectRequired: z.boolean().optional(),
  account: z.string().nullable(),
  directions: directions,
  mailSuggestions: z.boolean().optional(),
  mailFilter: gmailTriageFilter.optional(),
  mailFilterConfig: emailFilterConfig.optional(),
  mailCapabilities: mailCapabilities.optional(),
  mailComposeAuthorized: z.boolean().optional(),
  mailAnalysisRetry: z.object({ pending: z.number(), at: z.number(), quota: z.boolean() }).optional(),
  health: healthOptions.optional(),
  lastSync: z.number().nullable(),
  error: z.string().nullable(),
});
export const gmailAgentStatus = z.object({
  configured: z.boolean(),
  account: z.string().nullable(),
  reconnectRequired: z.boolean(),
  error: z.string().nullable(),
});
export const calendarLinkStatus = z.enum(["unlinked", "imported", "linked", "conflict"]);
export type CalendarLinkStatus = z.infer<typeof calendarLinkStatus>;

/** IDs and cursors are opaque to the receiver. No mail write capability is needed for intake. */
export interface ReceivedEmail {
  id: string;
  threadId?: string;
}
export type EmailPage = { messages: ReceivedEmail[] } & (
  | { nextPage: string; cursor?: never }
  | { nextPage?: undefined; cursor: string }
);
export class EmailCursorExpired extends Error {}
export interface Email {
  /** Establish a change feed and a safe starting checkpoint for this inbox. */
  start(): Promise<{ cursor: string; renewAt: number }>;
  renew(): Promise<number>;
  changes(cursor: string, page?: string): Promise<EmailPage>;
  inboxSince(
    since: number,
    page?: string,
  ): Promise<{ messages: ReceivedEmail[]; nextPage?: string }>;
  eligible?(id:string, since:number):Promise<boolean>;
  currentText?(id:string):Promise<string | null>;
  excerpt?(id: string, since?:number): Promise<{
    subject: string;
    sender?: string;
    snippet: string;
    receivedAt: number;
    labels?: string[];
    rfcMessageId?: string;
    inReplyTo?: string;
    references?: string[];
    icalUid?: string;
    isCalendarInvite?: boolean;
  } | null>;
  labels?(): Promise<GmailLabel[]>;
  stop(): Promise<void>;
}
export type EmailReceiver = (mailbox: string, message: ReceivedEmail) => Promise<void>;

export const eventFields = z.object({
  title: z.string().min(1).max(240),
  schedule: z.union([daySchedule, fixedSchedule]),
});
export type EventFields = z.infer<typeof eventFields>;
export interface CalendarEvent {
  id: string;
  version: string;
  fields: EventFields | null;
  personal: boolean;
  meeting?: z.infer<typeof meetingDetails>;
  icalUid?: string;
  cancelled?: boolean;
  ownerTag?: string;
}
export interface CalendarNotifications {
  subscribe(
    calendarId: string,
    endpoint: string,
    channel: string,
    token: string,
  ): Promise<{ resource: string; expires: number }>;
  stop(channel: string, resource: string): Promise<void>;
}
/** An absent destination is distinct from a missing event in a live calendar. */
export class CalendarDestinationMissing extends Error {}
export interface Calendar {
  notifications?: CalendarNotifications;
  remove(calendarId: string, id: string, version: string): Promise<void>;
  occurrences(
    start: string,
    end: string,
    page?: string,
  ): Promise<{ events: CalendarEvent[]; nextPage?: string }>;
  destination(ownerTag: string): Promise<string>;
  get(calendarId: string, id: string): Promise<CalendarEvent | null>;
  create(
    calendarId: string,
    id: string,
    fields: EventFields,
    ownerTag: string,
  ): Promise<CalendarEvent>;
  update(
    calendarId: string,
    id: string,
    version: string,
    fields: EventFields,
  ): Promise<CalendarEvent>;
}
