import { z } from "zod";
import type { TaskPlugin } from "../interfaces/task-plugins.ts";
import { textField } from "../interfaces/plugin-fields.ts";
import {
  dateField,
  logDay,
  logWorkflow,
  metric,
  minutesField,
  weeklySessions,
} from "./session-log.ts";
const project = textField({
  key: "project",
  label: "Project / courses",
  maxLength: 120,
  inlayLabel: "Project",
});
const entry = z.strictObject({ day: z.iso.date(), minutes: z.number().positive().optional() });
export const productivityPlugin: TaskPlugin = {
  id: "productivity",
  label: "Productivity",
  description: "Plan focused work and track deliverables.",
  metrics: [
    metric("productivity.sessions", "Work sessions", "sessions"),
    metric("productivity.minutes", "Focus time", "min"),
  ],
  goalSubtypes: [
    weeklySessions("productivity.weekly-work", "Weekly work sessions", "productivity.sessions"),
  ],
  subtypes: [
    {
      id: "productivity.work-session",
      label: "Work session",
      captureCommand: "work",
      icon: "book",
      schemaVersion: 1,
      schema: z.strictObject({ project: project.schema.optional() }),
      initialData: {},
      view: (_, data) => data,
      editor: [{ fields: [project.field] }],
      extraction: { project: "Explicitly named course or project. Omit when absent." },
      classification: {
        instructions:
          "Does the task describe the user spending time on school or professional work? Writing a draft, coding, studying, or reviewing material during a time block counts, even if the title never says session. A submission due date, a quick errand, a purchase or physical exercise alone does not count.",
      },
      workflow: logWorkflow({
        schema: entry,
        completionDetail: {field:"minutes", label:"How long did you spend?"},
        action: {
          id: "log", label: "Log session",
          fields: [dateField, { ...minutesField, required: false, label: "Actual minutes (optional)" }],
        },
        properties: (entry) => [{ label: "Duration", value: entry?.minutes == null ? null : entry.minutes + " min" }],
        defaults({ task, timeZone, today }) {
          return { day: logDay(task, timeZone, today) };
        },
        record: (input) => entry.parse(input),
        form: (e) => e,
        measure: (e) => {
          const source = { metricVersion: 1, sourceKey: "work", day: e.day };
          return [
            { ...source, metricId: "productivity.sessions", value: 1 },
            { ...source, metricId: "productivity.minutes", value: e.minutes ?? null },
          ];
        },
      }),
    },
    {
      id: "productivity.deadline",
      label: "Deadline",
      appliesTo: "event",
      captureCommand: "deadline",
      captureTiming: "deadline",
      icon: "calendar",
      schemaVersion: 1,
      schema: z.strictObject({}),
      initialData: {},
      view: (task) => task,
      classification: {
        instructions:
          "Does this event mark a cutoff for submissions, applications or another deliverable? Exclude exams, appointments and scheduled work sessions.",
      },
    },
  ],
};
