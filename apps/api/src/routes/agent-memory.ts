import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { AgentMemory } from "../core/agent-memory.ts";
import { agentEventKind, handlingChange } from "../interfaces/agent-events.ts";
import {
  agentMemoryState,
  agentPreference,
  emailPlaybookRule,
  emailPlaybookRuleInput,
  emailPlaybookState,
  handlingMemory,
  memorySettings,
  mutedSenderInput,
  preferenceInput,
  type SuggestedMute,
} from "../interfaces/agent-memory.ts";
import { jsonLimits } from "./json-body.ts";
import {
  accessErrors,
  conflict,
  jsonBody,
  jsonErrors,
  jsonResponse,
  missing,
} from "./responses.ts";

const params = z.object({ id: z.uuid() });
const senderQuery = z.object({ sender: z.string().trim().min(1).max(200) });
const optionalRevisionQuery = z.object({
  revision: z.coerce.number().int().nonnegative().optional(),
});

export const memoryOperations = {
  updateHandlingMemory: createRoute({
    method: "put",
    path: "/api/agents/memory/handling/{event}",
    operationId: "updateHandlingMemory",
    middleware: jsonLimits(),
    request: { params: z.object({ event: agentEventKind }), body: jsonBody(handlingChange) },
    responses: {
      200: jsonResponse(handlingMemory),
      409: conflict,
      ...accessErrors,
      ...jsonErrors,
    },
  }),
  listAgentMemory: createRoute({
    method: "get",
    path: "/api/agents/memory",
    operationId: "listAgentMemory",
    responses: { 200: jsonResponse(agentMemoryState), ...accessErrors },
  }),
  getEmailPlaybook: createRoute({
    method: "get",
    path: "/api/agents/memory/email-playbook",
    operationId: "getEmailPlaybook",
    responses: { 200: jsonResponse(emailPlaybookState), ...accessErrors },
  }),
  upsertEmailPlaybookRule: createRoute({
    method: "post",
    path: "/api/agents/memory/email-playbook/rules",
    operationId: "upsertEmailPlaybookRule",
    middleware: jsonLimits(),
    request: { body: jsonBody(emailPlaybookRuleInput) },
    responses: {
      200: jsonResponse(
        z.strictObject({ revision: z.int().nonnegative(), rule: emailPlaybookRule }),
      ),
      404: missing,
      409: conflict,
      ...accessErrors,
      ...jsonErrors,
    },
  }),
  deleteEmailPlaybookRule: createRoute({
    method: "delete",
    path: "/api/agents/memory/email-playbook/rules/{id}",
    operationId: "deleteEmailPlaybookRule",
    request: { params, query: optionalRevisionQuery },
    responses: {
      200: jsonResponse(z.strictObject({ revision: z.int().nonnegative(), removed: z.boolean() })),
      409: conflict,
      ...accessErrors,
    },
  }),
  muteEmailSender: createRoute({
    method: "post",
    path: "/api/agents/memory/email-playbook/muted",
    operationId: "muteEmailSender",
    middleware: jsonLimits(),
    request: { body: jsonBody(mutedSenderInput) },
    responses: {
      200: jsonResponse(
        z.strictObject({
          revision: z.int().nonnegative(),
          sender: z.string(),
          mutedSenders: z.array(z.string()),
        }),
      ),
      409: conflict,
      ...accessErrors,
      ...jsonErrors,
    },
  }),
  unmuteEmailSender: createRoute({
    method: "delete",
    path: "/api/agents/memory/email-playbook/muted",
    operationId: "unmuteEmailSender",
    request: { query: senderQuery },
    responses: {
      200: jsonResponse(
        z.strictObject({
          revision: z.int().nonnegative(),
          removed: z.boolean(),
          mutedSenders: z.array(z.string()),
        }),
      ),
      ...accessErrors,
    },
  }),
  dismissEmailMuteSuggestion: createRoute({
    method: "post",
    path: "/api/agents/memory/email-playbook/suggestions/dismiss",
    operationId: "dismissEmailMuteSuggestion",
    middleware: jsonLimits(),
    request: { body: jsonBody(mutedSenderInput) },
    responses: { 204: { description: "Suggestion dismissed" }, ...accessErrors, ...jsonErrors },
  }),
  setAgentMemory: createRoute({
    method: "put",
    path: "/api/agents/memory/settings",
    operationId: "setAgentMemory",
    middleware: jsonLimits(),
    request: { body: jsonBody(memorySettings) },
    responses: { 200: jsonResponse(memorySettings), ...accessErrors, ...jsonErrors },
  }),
  editAgentPreference: createRoute({
    method: "patch",
    path: "/api/agents/memory/{id}",
    operationId: "editAgentPreference",
    middleware: jsonLimits(),
    request: { params, body: jsonBody(preferenceInput) },
    responses: {
      200: jsonResponse(agentPreference),
      404: missing,
      409: conflict,
      ...accessErrors,
      ...jsonErrors,
    },
  }),
  forgetAgentPreference: createRoute({
    method: "delete",
    path: "/api/agents/memory/{id}",
    operationId: "forgetAgentPreference",
    request: { params },
    responses: { 204: { description: "Preference removed" }, ...accessErrors },
  }),
};

export interface AgentMemoryRouteHooks {
  suggestedMutes?: () => SuggestedMute[];
  onMutedSendersChanged?: (mutedSenders: string[]) => Promise<void> | void;
  onDismissMuteSuggestion?: (sender: string) => void;
}

export function agentMemoryRoutes(memory: AgentMemory, hooks: AgentMemoryRouteHooks = {}) {
  return new OpenAPIHono()
    .openapi(memoryOperations.updateHandlingMemory, (c) =>
      c.json(memory.updateHandling(c.req.valid("param").event, c.req.valid("json")), 200),
    )
    .openapi(memoryOperations.listAgentMemory, (c) =>
      c.json(memory.read(hooks.suggestedMutes?.() ?? []), 200),
    )
    .openapi(memoryOperations.getEmailPlaybook, (c) =>
      c.json(memory.emailPlaybook(hooks.suggestedMutes?.() ?? []), 200),
    )
    .openapi(memoryOperations.upsertEmailPlaybookRule, (c) =>
      c.json(memory.upsertEmailRule(c.req.valid("json")), 200),
    )
    .openapi(memoryOperations.deleteEmailPlaybookRule, (c) =>
      c.json(
        memory.deleteEmailRule(c.req.valid("param").id, c.req.valid("query").revision),
        200,
      ),
    )
    .openapi(memoryOperations.muteEmailSender, async (c) => {
      const result = memory.muteSender(c.req.valid("json").sender);
      hooks.onDismissMuteSuggestion?.(result.sender);
      await hooks.onMutedSendersChanged?.(result.mutedSenders);
      return c.json(result, 200);
    })
    .openapi(memoryOperations.unmuteEmailSender, async (c) => {
      const result = memory.unmuteSender(c.req.valid("query").sender);
      await hooks.onMutedSendersChanged?.(result.mutedSenders);
      return c.json(result, 200);
    })
    .openapi(memoryOperations.dismissEmailMuteSuggestion, (c) => {
      hooks.onDismissMuteSuggestion?.(c.req.valid("json").sender);
      return c.body(null, 204);
    })
    .openapi(memoryOperations.setAgentMemory, (c) =>
      c.json(memory.settings(c.req.valid("json").automatic), 200),
    )
    .openapi(memoryOperations.editAgentPreference, (c) =>
      c.json(memory.edit(c.req.valid("param").id, c.req.valid("json")), 200),
    )
    .openapi(memoryOperations.forgetAgentPreference, (c) => {
      memory.remove(c.req.valid("param").id);
      return c.body(null, 204);
    });
}
