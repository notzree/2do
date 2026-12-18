import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import type { PlannerPriorities } from "../core/priorities.ts";
import { priorities, prioritiesQuery } from "../interfaces/priorities.ts";
import { accessErrors, invalidInput, jsonResponse, named } from "./responses.ts";

export const readPriorities = createRoute({
  method: "get",
  path: "/api/planning/priorities",
  operationId: "readPriorities",
  "x-mcp": true,
  summary:
    "Today's top actionable tasks with reasons, blockers, next timed event and pending email reviews. Times in the supplied IANA zone.",
  request: { query: prioritiesQuery },
  responses: {
    200: jsonResponse(named(priorities, "Priorities")),
    ...accessErrors,
    400: invalidInput,
  },
});

export function priorityRoutes(service: PlannerPriorities) {
  return new OpenAPIHono().openapi(readPriorities, (c) =>
    c.json(service.read(c.req.valid("query").timeZone), 200),
  );
}
