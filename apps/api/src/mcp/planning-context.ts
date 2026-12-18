import { Temporal } from "@js-temporal/polyfill";
import type { Tool } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { SqlitePlannerDatabase } from "../db/planner.ts";
import type { AgentMemory } from "../core/agent-memory.ts";
import { taskId, timeZone } from "../interfaces/plan.ts";
import { dayPlanningToolName } from "./copilot-catalog.ts";

const input = z.strictObject({
  date: z.iso.date().describe("Local calendar day."),
  timeZone: timeZone.describe("IANA time zone used to resolve local midnight."),
  after: taskId.optional().describe("Cursor returned by this tool."),
});

const definition: Tool = {
  name: dayPlanningToolName,
  description: "Read a day's commitments, deadlines, open work, unfinished prerequisites and saved scheduling preferences. Use searchTasks for title or backlog searches.",
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  inputSchema: z.toJSONSchema(input, { io: "input" }) as Tool["inputSchema"],
};

export function planningDayInterval(date: string, zone: string) {
  const day = Temporal.PlainDate.from(date);
  return {
    start: day.toZonedDateTime(zone).toInstant().toString(),
    end: day.add({ days: 1 }).toZonedDateTime(zone).toInstant().toString(),
  };
}

export function dayPlanningContext(db: SqlitePlannerDatabase, memory: AgentMemory) {
  return {
    definition,
    call(args: Record<string, unknown>) {
      const parsed = input.safeParse(args);
      if (!parsed.success) return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
      const { date, timeZone, after } = parsed.data;
      const interval = planningDayInterval(date, timeZone);
      const page = db.search({ date, interval, after, status: "planned", limit: 24 });
      const prerequisites = db.unfinishedPrerequisites(page.tasks.map(t => t.id), 5, Temporal.Now.plainDateISO(timeZone).toString());
      const tasks = page.tasks.map(({ id, title, schedule, due, durationMinutes, kind, currentDay, workSessions, recurrence, reminder, meeting, tags }) => {
        const blockers = prerequisites.get(id) ?? [];
        return { id, title, kind, schedule, currentDay, due, durationMinutes, workSessions, recurrence, reminder, meeting, tags,
          blockedBy: blockers.slice(0, 4), moreBlockers: blockers.length > 4 };
      });
      const preferences = (["schedule", "work"] as const).flatMap((topic) =>
        memory.recall(topic).preferences.slice(0, 3).map(({ text }) => text),
      );
      return Response.json({ date, timeZone, tasks, preferences, nextCursor: page.nextCursor });
    },
  };
}
