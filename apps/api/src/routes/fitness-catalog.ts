import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import {
  changeFitnessMapping,
  createFitnessActivity,
  fitnessActivity,
  fitnessCatalog,
  type ChangeFitnessMapping,
} from "../interfaces/fitness-catalog.ts";
import type { CommitTaskWrite } from "../interfaces/database.ts";
import type { FitnessCatalog } from "../core/fitness-catalog.ts";
import { PlannerError } from "../core/planner-error.ts";
import { accessErrors, conflict, jsonBody, jsonErrors, jsonResponse } from "./responses.ts";
import { jsonLimits } from "./json-body.ts";

const path = "/api/fitness/catalog";
export const fitnessOperations = {
  readFitnessCatalog: createRoute({
    method: "get",
    path,
    operationId: "readFitnessCatalog",
    responses: { 200: jsonResponse(fitnessCatalog), 409: conflict, ...accessErrors },
  }),
  createFitnessActivity: createRoute({
    method: "post",
    path: path + "/activities",
    operationId: "createFitnessActivity",
    middleware: jsonLimits(),
    request: { body: jsonBody(createFitnessActivity) },
    responses: {
      200: jsonResponse(fitnessActivity),
      409: conflict,
      ...jsonErrors,
      ...accessErrors,
    },
  }),
  changeFitnessMapping: createRoute({
    method: "put",
    path: path + "/mapping",
    operationId: "changeFitnessMapping",
    middleware: jsonLimits(),
    request: { body: jsonBody(changeFitnessMapping) },
    responses: { 200: jsonResponse(fitnessCatalog), 409: conflict, ...jsonErrors, ...accessErrors },
  }),
};

export function fitnessRoutes(
  catalog: FitnessCatalog,
  enabled: () => boolean,
  types: () => string[],
  update: (mapping: ChangeFitnessMapping) => void,
  commit: CommitTaskWrite,
) {
  const requireFitness = () => {
    if (!enabled()) throw new PlannerError(409, "Enable Fitness to manage its activity catalog.");
  };
  const ops = fitnessOperations;
  return new OpenAPIHono()
    .openapi(ops.readFitnessCatalog, (c) => {
      requireFitness();
      return c.json(catalog.list(types()), 200);
    })
    .openapi(ops.createFitnessActivity, async (c) =>
      c.json(
        await commit(() => {
          requireFitness();
          return catalog.add(c.req.valid("json"));
        }),
        200,
      ),
    )
    .openapi(ops.changeFitnessMapping, async (c) =>
      c.json(
        await commit(() => {
          requireFitness();
          update(c.req.valid("json"));
          return catalog.list(types());
        }),
        200,
      ),
    );
}
