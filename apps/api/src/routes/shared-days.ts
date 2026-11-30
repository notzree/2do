import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { paragraphEdit, sharedParagraph } from "../interfaces/shared-day.ts";
import type { SharedDays } from "../core/shared-days.ts";
import type { CommitTaskWrite } from "../interfaces/database.ts";
import { jsonLimits } from "./json-body.ts";
import {
  accessErrors,
  conflict,
  jsonBody,
  jsonErrors,
  jsonResponse,
  missing,
} from "./responses.ts";

const params = z.object({ date: z.iso.date() });
export const sharedDayOperations = {
  readDayParagraphs: createRoute({
    operationId: "readDayParagraphs",
    method: "get",
    path: "/api/days/{date}/paragraphs",
    "x-mcp": true,
    summary: "Read stable paragraph anchors and current text on a collaborative notebook day.",
    request: { params },
    responses: { 200: jsonResponse(z.array(sharedParagraph)), 404: missing, ...accessErrors },
  }),
  editDayParagraph: createRoute({
    operationId: "editDayParagraph",
    method: "patch",
    path: "/api/days/{date}/paragraphs",
    "x-mcp": true,
    summary:
      "Edit one shared paragraph by anchor and expected text. Other paragraphs can change concurrently.",
    middleware: jsonLimits(160_000),
    request: { params, body: jsonBody(paragraphEdit) },
    responses: {
      204: { description: "Edit applied" },
      404: missing,
      409: conflict,
      ...jsonErrors,
      ...accessErrors,
    },
  }),
};
export function sharedDayRoutes(days: SharedDays, commit: CommitTaskWrite) {
  return new OpenAPIHono()
    .openapi(sharedDayOperations.readDayParagraphs, (c) =>
      c.json(days.list(c.req.valid("param").date), 200),
    )
    .openapi(sharedDayOperations.editDayParagraph, async (c) => {
      await commit(() => days.edit(c.req.valid("param").date, c.req.valid("json")));
      return c.body(null, 204);
    });
}
