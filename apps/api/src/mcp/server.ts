import { Validator, type Schema } from "@cfworker/json-schema";
import {
  createMcpHandler,
  ProtocolError,
  ProtocolErrorCode,
  Server,
  type Tool,
} from "@modelcontextprotocol/server";
import definitions from "./tools.json";
import { digestUuid, stableInboxKey } from "../core/agent-keys.ts";

// Generated OpenAPI tools share their validators with the ordinary planner API. Supply
// execution-owned fields after inference and validate the complete, bound request.
type InputSchema = Pick<Tool["inputSchema"], "type" | "properties" | "required">;
function withoutField(schema: InputSchema, field: string): InputSchema {
  const { [field]: _bound, ...properties } = schema.properties ?? {};
  return { ...schema, properties, required: schema.required?.filter((key) => key !== field) };
}
const commandKey = new Map([
  ["runPluginAction", "commandId"],
  ["proposeTime", "id"],
  ["proposeChanges", "id"],
]);

const catalog = definitions.map(({ name, description, annotations, inputSchema, ...route }) => ({
  tool: { name, description, annotations, inputSchema: inputSchema as Tool["inputSchema"] },
  route,
  validate: new Validator(structuredClone(inputSchema) as Schema, "2020-12"),
}));

export function plannerToolRequest(name: string, args: Record<string, unknown>) {
  const entry = catalog.find(({ tool }) => tool.name === name);
  if (!entry || !entry.validate.validate(args).valid)
    throw new Error("Invalid planner operation or arguments.");
  return makeRequest(entry, args);
}
function makeRequest(entry: (typeof catalog)[number], args: Record<string, unknown>) {
  const { route } = entry;
  const path = route.pathTemplate.replace(/\{(\w+)\}/g, (_, key: string) =>
    encodeURIComponent(String(args[key])),
  );
  const url = new URL("https://planner.internal" + path);
  for (const key of route.queryParameters ?? []) {
    if (args[key] !== undefined) url.searchParams.set(key, String(args[key]));
  }
  return new Request(url, {
    method: route.method,
    ...(route.requestBodyContentType && {
      headers: { "Content-Type": route.requestBodyContentType },
      body: JSON.stringify(args.requestBody),
    }),
  });
}

// The caller supplies a fetch bound to one planner. Tool arguments can only fill
// parameters of a registered route and never select a planner or an upstream host.
export function plannerMcpHandler(
  dispatch: (
    request: Request,
    operation: string,
    args: Record<string, unknown>,
  ) => Promise<Response>,
  include: (name: string) => boolean = () => true,
  extra?: { definition: Tool; call(args: Record<string, unknown>): Response },
  bindings?: { taskId?: string; conversation?: string; submission?: string },
  callRestriction?: () => string | undefined,
) {
  const enabled = catalog.filter(({ tool }) => include(tool.name));
  const bound = (entry: (typeof catalog)[number]) =>
    bindings?.taskId && entry.route.pathTemplate.startsWith("/api/tasks/{id}");
  return createMcpHandler(() => {
    const server = new Server(
      { name: "2do-planner", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler("tools/list", () => ({
      tools: [
        ...enabled.map((entry) => {
          const { tool } = entry;
          let inputSchema = bound(entry) ? withoutField(tool.inputSchema, "id") : tool.inputSchema;
          const key = bindings && commandKey.get(tool.name);
          if (key) {
            const body = inputSchema.properties!.requestBody as InputSchema;
            inputSchema = {
              ...inputSchema,
              properties: { ...inputSchema.properties, requestBody: withoutField(body, key) },
            };
          }
          return { ...tool, inputSchema };
        }),
        ...(extra ? [extra.definition] : []),
      ],
    }));
    server.setRequestHandler("tools/call", async ({ params }) => {
      const restriction = callRestriction?.();
      if (restriction) return { isError: true, content: [{ type: "text", text: restriction }] };
      const entry = enabled.find(({ tool }) => tool.name === params.name);
      let args = params.arguments ?? {};
      if (extra && params.name === extra.definition.name) return toolResult(extra.call(args));
      if (!entry) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Unknown planner tool");
      if (bound(entry)) {
        if (args.id !== undefined && args.id !== bindings!.taskId)
          return toolResult(
            Response.json(
              { error: "This tool is bound to the selected task. Omit the id argument." },
              { status: 403 },
            ),
          );
        args = { ...args, id: bindings!.taskId };
      }
      const key = bindings && commandKey.get(entry.tool.name);
      if (
        bindings &&
        key &&
        args.requestBody &&
        typeof args.requestBody === "object" &&
        !Array.isArray(args.requestBody)
      ) {
        const { [key]: _wireId, ...body } = args.requestBody as Record<string, unknown>;
        const uuid = digestUuid(
          await stableInboxKey([
            bindings.conversation,
            bindings.submission,
            entry.tool.name,
            { ...args, requestBody: body },
          ]),
        );
        args = { ...args, requestBody: { ...body, [key]: uuid } };
      }
      const validation = entry.validate.validate(args);
      if (!validation.valid) {
        const error = validation.errors.at(-1);
        return {
          isError: true,
          content: [
            { type: "text", text: `Invalid input ${error?.instanceLocation}: ${error?.error}` },
          ],
        };
      }
      return toolResult(await dispatch(makeRequest(entry, args), entry.tool.name, args));
    });
    return server;
  });
}

async function toolResult(response: Response) {
  const text = await response.text();
  return {
    isError: !response.ok,
    content: [{ type: "text" as const, text: text || `HTTP ${response.status}` }],
  };
}
