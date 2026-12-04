import { z } from "zod";
import { calendarLinkStatus, connectorKind, directions } from "../interfaces/connectors.ts";
import type { ConnectorEnv } from "./connection.ts";

export const connectorAgentToolNames = new Set([
  "guideGoogleConnection",
  "connectionStatus",
  "readRecoveryDays",
  "getCalendarLink",
  "calendarSyncDirections",
  "disconnectProvider",
  "setCalendarLink",
  "deletePublishedEvent",
  "proposeEmailDraft",
  "proposeEmailReply",
]);

const emailPayloadFields = {
  to: z.array(z.string().trim().min(1).max(320)).min(1).max(20),
  cc: z.array(z.string().trim().min(1).max(320)).max(20).default([]),
  subject: z.string().trim().min(1).max(240),
  body: z.string().trim().min(1).max(12_000),
  threadId: z.string().max(200).optional(),
  inReplyTo: z.string().max(320).optional(),
  references: z.array(z.string().max(320)).max(20).optional(),
  expectedThreadCount: z.int().nonnegative().optional(),
  newRecipients: z.array(z.string()).default([]),
  forceStaleThread: z.boolean().optional(),
};

const action = z.discriminatedUnion("op", [
  z.object({ op: z.literal("calendarSyncDirections"), before: directions, after: directions }),
  z.object({ op: z.literal("disconnectProvider") }),
  z.object({
    op: z.literal("setCalendarLink"),
    taskId: z.uuid(),
    revision: z.int().nonnegative(),
    before: calendarLinkStatus,
    enabled: z.boolean(),
  }),
  z.object({
    op: z.literal("deletePublishedEvent"),
    taskId: z.uuid(),
    revision: z.int().nonnegative(),
  }),
  z.object({
    op: z.literal("createEmailDraft"),
    ...emailPayloadFields,
  }),
  z.object({
    op: z.literal("sendEmailReply"),
    ...emailPayloadFields,
  }),
]);

export const reviewedConnectorCommand = z.object({
  kind: connectorKind,
  generation: z.string().min(1),
  account: z.email(),
  action,
});
export type ReviewedConnectorCommand = z.infer<typeof reviewedConnectorCommand>;

const gmailAllowedOps = new Set(["disconnectProvider", "createEmailDraft", "sendEmailReply"]);

export async function executeInboxConnector(
  env: Env,
  owner: string,
  operation: string,
  args: Record<string, unknown>,
  receiptId: string,
) {
  const command = reviewedConnectorCommand.parse(args);
  if (
    command.action.op !== operation ||
    (command.kind === "gmail" && !gmailAllowedOps.has(operation))
  )
    throw new Error("Connector action does not match its approval.");
  const ns = (env as unknown as ConnectorEnv).GOOGLE_CONNECTION;
  return ns.getByName(command.kind + "/" + owner).executeReviewed(command, receiptId);
}
