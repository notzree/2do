import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Habits } from "../core/habits.ts";
import type { TitleExtractor } from "../extractors/clairic.ts";
import type { CommitTaskWrite } from "../interfaces/database.ts";
import {
  habitDraft,
  habitPreview,
  habitPreviewInput,
  habitQuery,
  habitReport,
} from "../interfaces/habits.ts";
import { jsonLimits } from "./json-body.ts";
import {
  accessErrors,
  conflict,
  invalidInput,
  jsonBody,
  jsonErrors,
  jsonResponse,
  missing,
} from "./responses.ts";

export const habitOperations = {
  readHabits: createRoute({
    method: "get",
    path: "/api/planning/habits",
    operationId: "readHabits",
    "x-mcp": true,
    summary:
      "Review scheduled task habits, 28 days of recorded occurrences and next planned dates. Cancelled means skipped. Unlogged is unknown.",
    request: { query: habitQuery },
    responses: { 200: jsonResponse(habitReport), ...accessErrors, 400: invalidInput },
  }),
  previewHabit: createRoute({
    method: "post",
    path: "/api/planning/habits/preview",
    operationId: "previewHabit",
    summary: "Extract a reviewable habit schedule from the user's words without writing any tasks.",
    middleware: jsonLimits(),
    request: { body: jsonBody(habitPreviewInput) },
    responses: { 200: jsonResponse(habitPreview), ...accessErrors, ...jsonErrors },
  }),
  saveHabit: createRoute({
    method: "put",
    path: "/api/planning/habits/{id}",
    operationId: "saveHabit",
    summary:
      "Create a reviewed habit as a scheduled task. Replays with identical fields return its current revision.",
    middleware: jsonLimits(),
    request: { params: z.object({ id: z.uuid() }), body: jsonBody(habitDraft) },
    responses: {
      200: jsonResponse(z.strictObject({ id: z.uuid(), revision: z.int() })),
      ...accessErrors,
      ...jsonErrors,
      404: missing,
      409: conflict,
    },
  }),
};

export function habitRoutes(habits: Habits, commit: CommitTaskWrite, extract?: TitleExtractor) {
  return new OpenAPIHono()
    .openapi(habitOperations.readHabits, (c) => c.json(habits.read(c.req.valid("query")), 200))
    .openapi(habitOperations.previewHabit, async (c) =>
      c.json(await habits.preview(c.req.valid("json"), extract, c.req.raw.signal), 200),
    )
    .openapi(habitOperations.saveHabit, async (c) => {
      const { id, revision } = await commit(() =>
        habits.create(c.req.valid("param").id, c.req.valid("json")),
      );
      return c.json({ id, revision }, 200);
    });
}
