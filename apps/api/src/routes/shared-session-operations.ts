import { createRoute, z } from "@hono/zod-openapi";
import { jsonBody, jsonResponse, accessErrors, conflict, missing } from "./responses.ts";
import { imageId } from "../interfaces/images.ts";

const owner = z.string().regex(/^(?:me|[a-f0-9]{64})$/);
const params = z.object({ owner, day: z.iso.date() });
const path = <T extends string>(action: T) => `/api/shared-days/{owner}/{day}/${action}` as const;
export const invitation = z.strictObject({
  token: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.[0-9a-f]{32})?$/i),
});
export const sharedTaskCommand = z.strictObject({
  id: z.uuid(),
  title: z.string().trim().min(1).max(240),
});
const errors = {
  ...accessErrors,
  403: { description: "Page access denied" },
  404: missing,
  413: { description: "Page or request too large" },
};
export const sharedSessionOperations = {
  openSharedDay: createRoute({
    operationId: "openSharedDay",
    method: "post",
    path: path("open"),
    summary: "Open the owner's day for collaboration.",
    request: { params },
    responses: { 200: jsonResponse(z.object({ owner, day: z.iso.date() })), ...errors },
  }),
  inviteSharedDay: createRoute({
    operationId: "inviteSharedDay",
    method: "post",
    path: path("invite"),
    summary: "Get the owner's current invitation for this day.",
    request: { params },
    responses: { 200: jsonResponse(invitation), ...errors },
  }),
  revokeSharedDay: createRoute({
    operationId: "revokeSharedDay",
    method: "delete",
    path: path("invite"),
    summary: "Expire the invitation and remove all guests from this day.",
    request: { params },
    responses: { 204: { description: "Access revoked" }, ...errors },
  }),
  joinSharedDay: createRoute({
    operationId: "joinSharedDay",
    method: "post",
    path: path("join"),
    summary: "Join one day as the signed-in viewer.",
    request: { params, body: jsonBody(invitation) },
    responses: { 200: jsonResponse(z.object({ joined: z.literal(true) })), ...errors },
  }),
  readSharedDaySession: createRoute({
    operationId: "readSharedDaySession",
    method: "get",
    path: path("session"),
    summary: "Verify this browser's access to the day.",
    request: { params },
    responses: {
      200: jsonResponse(z.object({ viewer: z.string(), owner: z.boolean() })),
      ...errors,
    },
  }),
  readSharedDayReferences: createRoute({
    operationId: "readSharedDayReferences",
    method: "get",
    path: path("references"),
    summary: "Read labels for references present on this day.",
    request: { params },
    responses: { 200: jsonResponse(z.record(z.string(), z.string())), ...errors },
  }),
  readSharedDayImage: createRoute({
    operationId: "readSharedDayImage",
    method: "get",
    path: path("image"),
    summary: "Read an image embedded on this day.",
    request: { params, query: z.object({ id: imageId }) },
    responses: {
      200: {
        description: "Embedded image",
        content: { "image/*": { schema: { type: "string", format: "binary" } } },
      },
      ...errors,
    },
  }),
  addSharedDayTask: createRoute({
    operationId: "addSharedDayTask",
    method: "post",
    path: path("task"),
    summary: "Create a planner task and append its reference once per command ID.",
    request: { params, body: jsonBody(sharedTaskCommand) },
    responses: { 200: jsonResponse(z.object({ id: z.uuid() })), 409: conflict, ...errors },
  }),
  connectSharedDay: createRoute({
    operationId: "connectSharedDay",
    method: "get",
    path: path("socket"),
    summary: "Upgrade to the day-scoped binary Yjs editing connection.",
    request: { params, query: z.object({ viewer: owner.optional() }) },
    responses: { 101: { description: "Switching to WebSocket" }, ...errors },
  }),
};
