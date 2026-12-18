import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import type { PlannerPriorities } from "../core/priorities.ts";
import { priorities, prioritiesQuery, priorityFeedback } from "../interfaces/priorities.ts";
import { jsonLimits } from "./json-body.ts";
import {
  accessErrors,
  conflict,
  invalidInput,
  jsonBody,
  jsonErrors,
  jsonResponse,
  named,
} from "./responses.ts";

const snapshot = jsonResponse(named(priorities, "Priorities"));

export const readPriorities = createRoute({
  method: "get",
  path: "/api/planning/priorities",
  operationId: "readPriorities",
  "x-mcp": true,
  summary:
    "Read personalized next actions, reasons, blockers, next commitment and pending email reviews. If busy, availableAt is the next opening. Omit tuning for normal planning.",
  request: { query: prioritiesQuery },
  responses: {
    200: snapshot,
    ...accessErrors,
    400: invalidInput,
  },
});

// Only a direct user choice can teach the ranker. This operation is deliberately
// absent from the agent tool catalog.
export const recordPriorityFeedback = createRoute({
  method: "post",
  path: "/api/planning/priorities/feedback",
  operationId: "recordPriorityFeedback",
  summary: "Compare two areas, adjust today's focus, pause questions or reset learned preferences.",
  middleware: jsonLimits(),
  request: { body: jsonBody(named(priorityFeedback, "PriorityFeedback")) },
  responses: { 200: snapshot, ...accessErrors, ...jsonErrors, 409: conflict },
});

export function priorityRoutes(service: PlannerPriorities) {
  return new OpenAPIHono()
    .openapi(readPriorities, (c) => {
      const { timeZone, tuning } = c.req.valid("query");
      return c.json(service.read(timeZone, Date.now(), tuning === "1"), 200);
    })
    .openapi(recordPriorityFeedback, (c) => c.json(service.feedback(c.req.valid("json")), 200));
}
