import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { PlannerReminders } from "../core/reminders.ts";
import type { CommitTaskWrite } from "../interfaces/database.ts";
import {
  itemRemindersResponse,
  reminderInput,
  reminderRule,
  reminderSettings,
  reminderSubscription,
  remindersResponse,
} from "../interfaces/reminders.ts";
import {
  accessErrors,
  conflict,
  jsonBody,
  jsonErrors,
  jsonResponse,
  missing,
} from "./responses.ts";
import { jsonLimits } from "./json-body.ts";

const params = z.object({ id: z.uuid() });
const receipt = z.object({ id: z.uuid() });
const path = "/api/reminders/{id}";
const failures = { ...accessErrors, ...jsonErrors, 404: missing, 409: conflict };
const ok = { 200: jsonResponse(receipt), ...failures };
const occurrence = z.strictObject({ occurrence: z.uuid() });

export const reminderOperations = {
  previewItemReminder:createRoute({operationId:"previewItemReminder",method:"get",path:"/api/reminders/preview/{id}","x-mcp":true,summary:"Preview an item's effective reminder time including the configured time zone, quiet hours and pause state",request:{params,query:z.object({anchor:z.enum(["start","due"]),minutes:z.string().regex(/^\d{1,5}$/).refine(s=>Number(s)<=43200)})},responses:{200:jsonResponse(z.object({at:z.number().nullable(),timeZone:z.string(),note:z.string().nullable()})),...failures}}),
  readItemReminders: createRoute({
    operationId: "readItemReminders",
    method: "get",
    path: "/api/tasks/{id}/reminders",
    summary: "Read one task or event’s reminder rules and delivery settings",
    request: { params },
    responses: { 200: jsonResponse(itemRemindersResponse), ...accessErrors, 404: missing },
  }),
  listReminders: createRoute({
    operationId: "listReminders",
    method: "get",
    path: "/api/reminders",
    summary: "List reminder rules, delivery settings and their next wakeup",
    "x-mcp": true,
    responses: { 200: jsonResponse(remindersResponse), ...accessErrors },
  }),
  setReminderSettings: createRoute({
    operationId: "setReminderSettings",
    "x-mcp": true,
    method: "put",
    path: "/api/reminders/settings",
    summary: "Set notification timezone, pause, date-only time and quiet hours",
    middleware: jsonLimits(),
    request: { body: jsonBody(reminderSettings) },
    responses: { 200: jsonResponse(reminderSettings), ...failures },
  }),
  setReminder: createRoute({
    operationId: "setReminder",
    method: "put",
    path,
    summary:
      "Create or edit a timed reminder, daily brief, scheduled agent run or planner-wide due rule by stable ID. For standing email handling use agent memory in Main.",
    "x-mcp": true,
    middleware: jsonLimits(),
    request: { params, body: jsonBody(reminderInput) },
    responses: { 200: jsonResponse(reminderRule), ...failures },
  }),
  deleteReminder: createRoute({
    operationId: "deleteReminder",
    method: "delete",
    path,
    summary: "Cancel a reminder and pending deliveries",
    "x-mcp": true,
    request: { params },
    responses: ok,
  }),
  snoozeReminder: createRoute({
    operationId: "snoozeReminder",
    method: "post",
    path: "/api/reminders/{id}/snooze",
    summary: "Snooze one delivered occurrence by its inbox notification ID",
    "x-mcp": true,
    middleware: jsonLimits(),
    request: { params, body: jsonBody(occurrence.extend({ minutes: z.int().min(1).max(10080) })) },
    responses: ok,
  }),
  dismissReminder: createRoute({
    operationId: "dismissReminder",
    method: "post",
    path: "/api/reminders/{id}/dismiss",
    summary: "Dismiss one reminder occurrence by its inbox notification ID",
    "x-mcp": true,
    middleware: jsonLimits(),
    request: { params, body: jsonBody(occurrence) },
    responses: ok,
  }),
  testReminderDevice:createRoute({operationId:"testReminderDevice",method:"post",path:"/api/reminders/push/{id}/test",summary:"Send a test notification to the signed-in device",request:{params},responses:{200:jsonResponse(z.object({accepted:z.boolean()})),...failures}}),
  subscribeReminderPush: createRoute({
    operationId: "subscribeReminderPush",
    method: "put",
    path: "/api/reminders/push/{id}",
    summary: "Subscribe this device for planner notifications",
    middleware: jsonLimits(),
    request: { params, body: jsonBody(reminderSubscription) },
    responses: ok,
  }),
  unsubscribeReminderPush: createRoute({
    operationId: "unsubscribeReminderPush",
    method: "delete",
    path: "/api/reminders/push/{id}",
    summary: "Unsubscribe this device from planner notifications",
    request: { params },
    responses: ok,
  }),
};
export function reminderRoutes(service: PlannerReminders, commit: CommitTaskWrite) {
  const ops = reminderOperations;
  return new OpenAPIHono<{ Bindings: { viewerConversation?: string } }>()
    .openapi(ops.previewItemReminder,c=>{const q=c.req.valid("query");return c.json(service.preview(c.req.valid("param").id,q.anchor,Number(q.minutes)),200);})
    .openapi(ops.testReminderDevice,async c=>c.json(await service.testDevice(c.req.valid("param").id),200))
    .openapi(ops.readItemReminders, c => c.json(service.forTask(c.req.valid("param").id), 200))
    .openapi(ops.listReminders, (c) => c.json(service.list(), 200))
    .openapi(ops.setReminderSettings, async (c) =>
      c.json(await commit(() => service.configure(c.req.valid("json"))), 200),
    )
    .openapi(ops.setReminder, async (c) =>
      c.json(
        await commit(() =>
          service.set(
            c.req.valid("param").id,
            c.req.valid("json"),
            Date.now(),
            c.env?.viewerConversation,
          ),
        ),
        200,
      ),
    )
    .openapi(ops.deleteReminder, async (c) =>
      c.json(await commit(() => service.remove(c.req.valid("param").id)), 200),
    )
    .openapi(ops.snoozeReminder, async (c) =>
      c.json(
        await commit(() =>
          service.act(
            c.req.valid("param").id,
            c.req.valid("json").occurrence,
            c.req.valid("json").minutes,
          ),
        ),
        200,
      ),
    )
    .openapi(ops.dismissReminder, async (c) =>
      c.json(
        await commit(() => service.act(c.req.valid("param").id, c.req.valid("json").occurrence)),
        200,
      ),
    )
    .openapi(ops.subscribeReminderPush, async (c) =>
      c.json(
        await commit(() => service.subscribe(c.req.valid("param").id, c.req.valid("json"))),
        200,
      ),
    )
    .openapi(ops.unsubscribeReminderPush, async (c) =>
      c.json(await commit(() => service.unsubscribe(c.req.valid("param").id)), 200),
    );
}
