import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { AgentMemory } from "../core/agent-memory.ts";
import { agentMemoryState, agentPreference, memorySettings, preferenceInput } from "../interfaces/agent-memory.ts";
import { jsonLimits } from "./json-body.ts";
import { accessErrors, conflict, jsonBody, jsonErrors, jsonResponse, missing } from "./responses.ts";

const params = z.object({ id: z.uuid() });
export const memoryOperations = {
  listAgentMemory: createRoute({
    method: "get", path: "/api/agents/memory", operationId: "listAgentMemory",
    responses: { 200: jsonResponse(agentMemoryState), ...accessErrors },
  }),
  setAgentMemory: createRoute({
    method: "put", path: "/api/agents/memory/settings", operationId: "setAgentMemory",
    middleware: jsonLimits(), request: { body: jsonBody(memorySettings) },
    responses: { 200: jsonResponse(memorySettings), ...accessErrors, ...jsonErrors },
  }),
  editAgentPreference: createRoute({
    method: "patch", path: "/api/agents/memory/{id}", operationId: "editAgentPreference",
    middleware: jsonLimits(), request: { params, body: jsonBody(preferenceInput) },
    responses: { 200: jsonResponse(agentPreference), 404: missing, 409: conflict, ...accessErrors, ...jsonErrors },
  }),
  forgetAgentPreference: createRoute({
    method: "delete", path: "/api/agents/memory/{id}", operationId: "forgetAgentPreference",
    request: { params }, responses: { 204: { description: "Preference removed" }, ...accessErrors },
  }),
};

export function agentMemoryRoutes(memory: AgentMemory) {
  return new OpenAPIHono()
    .openapi(memoryOperations.listAgentMemory, (c) => c.json(memory.read(), 200))
    .openapi(memoryOperations.setAgentMemory, (c) => c.json(memory.settings(c.req.valid("json").automatic), 200))
    .openapi(memoryOperations.editAgentPreference, (c) => c.json(memory.edit(c.req.valid("param").id, c.req.valid("json")), 200))
    .openapi(memoryOperations.forgetAgentPreference, (c) => {
      memory.remove(c.req.valid("param").id);
      return c.body(null, 204);
    });
}
