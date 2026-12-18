import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  assignDay,
  planRequest,
  planWindow,
  planWindowQuery,
  proposal,
  overview,
  seriesEdit,
  type PlanRequest,
  type ScheduleProposal,
} from "../interfaces/planning.ts";
import { reportRange } from "../interfaces/plugin-reports.ts";
import type { PlanningSchedules } from "../core/planning-schedules.ts";
import type { Planner } from "../core/planner.ts";
import type { Recurrences } from "../core/recurrences.ts";
import type { PlannerOverview } from "../core/overview.ts";
import type { PlannerWindows } from "../core/plan-window.ts";
import type { CommitTaskWrite } from "../interfaces/database.ts";
import {
  accessErrors,
  conflict,
  invalidInput,
  jsonBody,
  jsonErrors,
  jsonResponse,
  named,
} from "./responses.ts";
import { jsonLimits } from "./json-body.ts";
const receipt = z.object({ revision: z.int() });
const writeErrors = { ...accessErrors, ...jsonErrors, 409: conflict };
export const planningOperations = {
  readPlanWindow: createRoute({
    method: "post",
    path: "/api/planning/window",
    operationId: "readPlanWindow",
    summary: "Prepare and read the visible notebook days, related tasks and backlog count",
    request: { query: planWindowQuery },
    responses: { 200: jsonResponse(named(planWindow, "PlanWindow")), ...writeErrors },
  }),
  readCalendarRange: createRoute({
    method: "post",
    path: "/api/planning/calendar-range",
    operationId: "readCalendarRange",
    "x-mcp": true,
    "x-mcp-annotations": {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    summary:
      "Prepare native recurring occurrences for a viewed calendar range (exclusive end). Then search the range or read its day context.",
    request: {
      query: reportRange.refine(
        (r) => Date.parse(r.to) - Date.parse(r.from) <= 62 * 86400000,
        "Choose a range up to 62 days.",
      ),
    },
    responses: { 200: jsonResponse(receipt), ...writeErrors },
  }),
  assignTaskDay: createRoute({
    method: "post",
    path: "/api/planning/assign-day",
    operationId: "assignTaskDay",
    "x-mcp": true,
    summary:
      "Assign selected tasks to a day together, preserving their timed intervals and work sessions",
    middleware: jsonLimits(),
    request: { body: jsonBody(assignDay) },
    responses: { 200: jsonResponse(receipt), ...writeErrors },
  }),
  readOverview: createRoute({
    method: "get",
    path: "/api/planning/overview",
    operationId: "readOverview",
    "x-mcp": true,
    summary:
      "Read period statistics, tag groups, measured duration comparisons, coverage and source records",
    request: { query: reportRange },
    responses: { 200: jsonResponse(overview), ...accessErrors, 400: invalidInput },
  }),
  proposeSchedule: createRoute({
    method: "post",
    path: "/api/planning/proposals",
    operationId: "proposeSchedule",
    "x-mcp-annotations": {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    "x-mcp": true,
    summary:
      "Preview dependency-aware work sessions across available hours and explain shortages. Read only.",
    middleware: jsonLimits(),
    request: { body: jsonBody(planRequest) },
    responses: { 200: jsonResponse(proposal), ...writeErrors },
  }),
  applySchedule: createRoute({
    method: "post",
    path: "/api/planning/apply",
    operationId: "applySchedule",
    "x-mcp": true,
    summary: "Apply a reviewed schedule atomically at its planner revision",
    middleware: jsonLimits(),
    request: { body: jsonBody(proposal) },
    responses: { 200: jsonResponse(receipt), ...writeErrors },
  }),
  readScheduleChange: createRoute({
    method: "get",
    path: "/api/planning/calendar-change",
    operationId: "readScheduleChange",
    "x-mcp": true,
    summary: "Read a revised schedule suggested after calendar sync",
    responses: { 200: jsonResponse(proposal.nullable()), ...accessErrors },
  }),
  editSeries: createRoute({
    method: "post",
    path: "/api/planning/series/{id}",
    operationId: "editSeries",
    "x-mcp": true,
    summary:
      "Change a recurring series or following occurrences, or stop repeating. Use updateTask for one occurrence.",
    middleware: jsonLimits(),
    request: { params: z.object({ id: z.uuid() }), body: jsonBody(seriesEdit) },
    responses: { 200: jsonResponse(receipt), ...writeErrors },
  }),
};
export function planningRoutes(
  planner: Planner,
  schedules: PlanningSchedules,
  series: Recurrences,
  stats: PlannerOverview,
  commit: CommitTaskWrite,
  windows: PlannerWindows,
) {
  const ops = planningOperations;
  return new OpenAPIHono()
    .openapi(ops.readPlanWindow, async (c) =>
      c.json(await windows.read(c.req.valid("query"), commit), 200),
    )
    .openapi(ops.readCalendarRange, async (c) => {
      const { from, to } = c.req.valid("query");
      return c.json(
        await commit(() => {
          series.ensureRange(from, to);
          return { revision: planner.revision() };
        }),
        200,
      );
    })
    .openapi(ops.assignTaskDay, async (c) =>
      c.json(await commit(() => schedules.assign(c.req.valid("json"))), 200),
    )
    .openapi(ops.readOverview, (c) => {
      const { from, to } = c.req.valid("query");
      return c.json(stats.read(from, to), 200);
    })
    .openapi(ops.proposeSchedule, async (c) =>
      c.json(await commit(() => schedules.propose(c.req.valid("json"))), 200),
    )
    .openapi(ops.applySchedule, async (c) =>
      c.json(await commit(() => schedules.apply(c.req.valid("json"))), 200),
    )
    .openapi(ops.readScheduleChange, (c) => c.json(schedules.pending(), 200))
    .openapi(ops.editSeries, async (c) =>
      c.json(
        await commit(() => {
          const { revision, scope, ...change } = c.req.valid("json");
          series.edit(c.req.valid("param").id, revision, scope, change);
          return { revision: planner.revision() };
        }),
        200,
      ),
    );
}
