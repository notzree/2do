import { z } from "zod";
import type { Tool } from "@modelcontextprotocol/server";
import { recordKind, recordScopeKey } from "../interfaces/agents-workspace.ts";
import { PlannerError } from "../core/planner-error.ts";

const input = z.strictObject({
  kind: recordKind.describe("Use task for tasks, events and deadlines."),
  id: z.string().min(1).describe("Exact selected record ID, or YYYY-MM-DD for a day."),
  after: z.uuid().optional().describe("Next cursor for a day's tasks."),
});
const definition: Tool = {
  name: "readReferencedRecord",
  description: "Read a planner record explicitly referenced in the current message. A day includes its notebook and scheduled work.",
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  inputSchema: z.toJSONSchema(input, { io: "input" }) as Tool["inputSchema"],
};

export function commentReferenceTool(scope: () => string[], read: (args: z.infer<typeof input>) => unknown) {
  return {
    definition,
    call(args: Record<string, unknown>) {
      const parsed = input.safeParse(args);
      if (!parsed.success) return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
      try {
        if (!scope().includes(recordScopeKey(parsed.data.kind, parsed.data.id)))
          throw new PlannerError(403, "Select this record with @ in the current message to read it.");
        return Response.json(read(parsed.data));
      } catch (e) {
        if (e instanceof PlannerError) return Response.json({ error: e.message }, { status: e.status });
        throw e;
      }
    },
  };
}
