import {inboxItem} from "../interfaces/agent-inbox.ts";
import {jsonLimits} from "./json-body.ts";
import { createRoute, z } from "@hono/zod-openapi";
import {
  healthOptions, recoveryRange, recoveryDay,
  connectorKind, gmailTriageFilter, emailFilterConfig, gmailLabel,
  mailCapabilities, emailComposeInput,
  connectionGuideKind,
  connectorStatus,
  gmailAgentStatus,
  directions,
  calendarLinkStatus,
} from "../interfaces/connectors.ts";
import { jsonBody, jsonResponse, accessErrors, conflict, invalidInput } from "./responses.ts";
const params = z.object({ kind: connectorKind });
const eventParams = z.object({ id: z.uuid() });
const linkResponse = jsonResponse(z.object({ status: calendarLinkStatus }));
const oauthCallbackQuery = z.object({
  state: z.string(),
  code: z.string().optional(),
  error: z.string().optional(),
});
export const connectionGuideResult=z.union([inboxItem,z.object({status:z.literal("complete"),text:z.string()})]);
export const connectionOperations = {
  guide:createRoute({method:"post",path:"/api/connections/guide",operationId:"guideGoogleConnection","x-mcp":true,
    summary:"Guide consent for platform connections or Gmail search in Main. Use gmail-agent for Gmail search.",
    middleware:jsonLimits(), request:{body:jsonBody(z.strictObject({kind:connectionGuideKind.optional()}))},
    responses:{200:jsonResponse(connectionGuideResult),...accessErrors},
  }),
  status: createRoute({
    method: "get",
    path: "/api/connections/{kind}",
    operationId: "connectionStatus",
    "x-mcp": true,
    request: { params },
    responses: { 200: jsonResponse(connectorStatus), ...accessErrors },
  }),
  begin: createRoute({
    method: "post",
    path: "/api/connections/{kind}/authorize",
    operationId: "authorizeConnection",
    middleware: jsonLimits(),
    request: { params, body: jsonBody(z.union([directions, healthOptions, mailCapabilities, z.strictObject({})])) },
    responses: { 200: jsonResponse(z.object({ url: z.url() })), 400: invalidInput, ...accessErrors },
  }),
  callback: createRoute({
    method: "get",
    path: "/api/connections/{kind}/callback",
    operationId: "completeConnection",
    request: {
      params,
      query: oauthCallbackQuery,
    },
    responses: {
      303: { description: "Return to Connections settings" },
      400: { description: "Invalid or declined consent" },
      ...accessErrors,
    },
  }),
  gmailAgentStatus: createRoute({
    method: "get", path: "/api/connections/gmail/agent", operationId: "readGmailAgentConnection",
    responses: { 200: jsonResponse(gmailAgentStatus), ...accessErrors },
  }),
  gmailAgentBegin: createRoute({
    method: "post", path: "/api/connections/gmail/agent/authorize", operationId: "authorizeGmailAgent",
    responses: { ...accessErrors, 200: jsonResponse(z.object({ url: z.url() })), 409: conflict,
      503: jsonResponse(z.object({ error: z.string() }), "Authentication or Gmail agent OAuth unavailable") },
  }),
  gmailAgentCallback: createRoute({
    method: "get", path: "/api/connections/gmail/agent/callback", operationId: "completeGmailAgent",
    request: { query: oauthCallbackQuery },
    responses: { 303: { description: "Return to Agents settings" },
      400: { description: "Invalid or declined consent" }, ...accessErrors },
  }),
  gmailAgentRemove: createRoute({
    method: "delete", path: "/api/connections/gmail/agent", operationId: "disconnectGmailAgent",
    responses: { 204: { description: "Disconnected" }, ...accessErrors },
  }),
  healthOptions: createRoute({
    method: "put",
    path: "/api/connections/google-health/options",
    operationId: "setHealthOptions",
    middleware: jsonLimits(),
    request: { body: jsonBody(healthOptions) },
    responses: { 200: jsonResponse(z.object({ authorized: z.boolean() })), ...accessErrors },
  }),
  backfill: createRoute({
    method: "post",
    path: "/api/connections/google-health/track",
    operationId: "backfillWorkoutTasks",
    middleware: jsonLimits(),
    request: { body: jsonBody(recoveryRange) },
    responses: {
      200: jsonResponse(z.object({ examined: z.int(), newItems: z.int() })),
      409: conflict,
      ...accessErrors,
    },
  }),
  recovery: createRoute({
    method: "get",
    path: "/api/connections/google-health/recovery",
    operationId: "readRecoveryDays",
    "x-mcp": true,
    summary:
      "Read authorized daily sleep, resting heart rate and HRV with personal baselines (exclusive end).",
    request: { query: recoveryRange },
    responses: { 200: jsonResponse(z.array(recoveryDay)), ...accessErrors },
  }),
  recentWorkouts: createRoute({
    method: "get", path: "/api/connections/google-health/workouts", operationId: "recentWearableWorkouts",
    responses: {200: jsonResponse(z.array(z.object({activity:z.string(), exerciseLabel:z.string().optional(), start:z.iso.datetime(), minutes:z.number(), km:z.number().nullable()}))), ...accessErrors},
  }),
  mailFilter: createRoute({
    method: "put", path: "/api/connections/gmail/triage-filter", operationId: "setGmailTriageFilter",
    summary: "Choose which Gmail inbox categories are eligible for proactive analysis",
    middleware: jsonLimits(),
    request: { body: jsonBody(z.strictObject({ filter: gmailTriageFilter })) },
    responses: { 200: jsonResponse(z.object({ filter: gmailTriageFilter })), 409: conflict, ...accessErrors },
  }),
  mailFilterConfig: createRoute({
    method: "put", path: "/api/connections/gmail/filter", operationId: "setGmailFilterConfig",
    summary: "Configure granular Gmail inbox category toggles, custom labels, and noise guards",
    middleware: jsonLimits(),
    request: { body: jsonBody(emailFilterConfig) },
    responses: { 200: jsonResponse(emailFilterConfig), 409: conflict, ...accessErrors },
  }),
  gmailLabels: createRoute({
    method: "get", path: "/api/connections/gmail/labels", operationId: "listGmailLabels",
    summary: "List Gmail labels available for custom include/exclude triage rules",
    request: { query: z.object({ refresh: z.enum(["true", "false"]).optional() }) },
    responses: { 200: jsonResponse(z.array(gmailLabel)), 409: conflict, ...accessErrors },
  }),
  mailSuggestions: createRoute({
    method: "put", path: "/api/connections/gmail/suggestions", operationId: "setMailSuggestions",
    summary: "Allow new Gmail subjects and excerpts to be analyzed for task proposals",
    middleware: jsonLimits(),
    request: {body: jsonBody(z.strictObject({enabled:z.boolean()}))},
    responses: {200:jsonResponse(z.object({enabled:z.boolean()})), 409:conflict, ...accessErrors},
  }),
  mailCapabilities: createRoute({
    method: "put",
    path: "/api/connections/gmail/capabilities",
    operationId: "setMailCapabilities",
    summary: "Enable or disable Gmail drafting and sending capabilities independently",
    middleware: jsonLimits(),
    request: { body: jsonBody(mailCapabilities) },
    responses: {
      200: jsonResponse(z.object({ authorized: z.boolean(), mailCapabilities })),
      ...accessErrors,
    },
  }),
  proposeEmailDraft: createRoute({
    method: "post",
    path: "/api/connections/gmail/drafts",
    operationId: "proposeEmailDraft",
    "x-mcp": true,
    summary:
      "Prepare an unsent Gmail draft (optionally threaded via threadId). Returns a reviewable inbox proposal or auto-saves if auto-drafting is enabled.",
    middleware: jsonLimits(),
    request: { body: jsonBody(emailComposeInput) },
    responses: { 200: jsonResponse(inboxItem), 409: conflict, ...accessErrors },
  }),
  proposeEmailReply: createRoute({
    method: "post",
    path: "/api/connections/gmail/replies",
    operationId: "proposeEmailReply",
    "x-mcp": true,
    summary:
      "Prepare a Gmail reply or email for human review and approval before sending. Include threadId when replying to an existing thread.",
    middleware: jsonLimits(),
    request: { body: jsonBody(emailComposeInput) },
    responses: { 200: jsonResponse(inboxItem), 409: conflict, ...accessErrors },
  }),
  options: createRoute({
    method: "put",
    path: "/api/connections/google-calendar/options",
    operationId: "calendarSyncDirections",
    "x-mcp": true,
    middleware: jsonLimits(),
    request: { body: jsonBody(directions) },
    responses: { 200: jsonResponse(z.object({ authorized: z.boolean() })), ...accessErrors },
  }),
  remove: createRoute({
    method: "delete",
    path: "/api/connections/{kind}",
    operationId: "disconnectProvider",
    "x-mcp": true,
    request: { params },
    responses: { 204: { description: "Disconnected" }, ...accessErrors },
  }),
  link: createRoute({
    method: "put",
    path: "/api/events/{id}/calendar-link",
    operationId: "setCalendarLink",
    "x-mcp": true,
    middleware: jsonLimits(),
    request: { params: eventParams, body: jsonBody(z.strictObject({ enabled: z.boolean() })) },
    responses: { 200: linkResponse, 409: conflict, ...accessErrors },
  }),
  deleteEvent: createRoute({
    method: "delete",
    path: "/api/events/{id}/calendar-link",
    operationId: "deletePublishedEvent",
    "x-mcp": true,
    request: {
      params: eventParams,
      query: z.object({
        revision: z
          .preprocess(
            (v) => (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v),
            z.number().int().nonnegative(),
          )
          .openapi({ type: "integer", minimum: 0 }),
      }),
    },
    responses: {
      202: jsonResponse(z.object({ queued: z.literal(true) })),
      409: conflict,
      ...accessErrors,
    },
  }),
  readLink: createRoute({
    method: "get",
    path: "/api/events/{id}/calendar-link",
    operationId: "getCalendarLink",
    "x-mcp": true,
    request: { params: eventParams },
    responses: { 200: linkResponse, ...accessErrors },
  }),
};
