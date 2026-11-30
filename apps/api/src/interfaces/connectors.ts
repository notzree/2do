import { z } from "zod";
import { fixedSchedule, daySchedule } from "./plan.ts";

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
  recovery: z.boolean(), chatRecovery: z.boolean(), trackWorkouts: z.boolean(),
});
export type HealthOptions = z.infer<typeof healthOptions>;
export const defaultHealthOptions: HealthOptions = { recovery: false, chatRecovery: false, trackWorkouts: false };
export const recoveryMetric = z.enum(["sleep", "restingHr", "hrv"]);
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
  currentText?(id:string):Promise<string>;
  excerpt?(id: string, since?:number): Promise<{subject:string; snippet:string; receivedAt:number} | null>;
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
