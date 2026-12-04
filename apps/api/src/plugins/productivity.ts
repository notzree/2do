import { z } from "zod";
import type { TaskPlugin } from "../interfaces/task-plugins.ts";
import { textField, textListField } from "../interfaces/plugin-fields.ts";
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
const agenda = textListField({
  key: "agenda",
  label: "Agenda topics",
  maxItems: 30,
  maxLength: 240,
});
const entry = z.strictObject({study:z.boolean().optional(), day: z.iso.date(), minutes: z.number().positive().optional() });
export const productivityPlugin: TaskPlugin = {
  id: "productivity",
  label: "Productivity",
  description: "Plan focused work, prepare for meetings, and track deliverables.",
  metrics: [
    metric("productivity.sessions", "Work sessions", "sessions"),
    metric("productivity.study-sessions","Study sessions","sessions"),
    metric("productivity.minutes", "Focus time", "min"),
  ],
  goalSubtypes: [
    weeklySessions("productivity.weekly-work", "Weekly work sessions", "productivity.sessions", "Is this a goal for a weekly number of focused work or study sessions?"),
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
        form: (e) => ({day:e.day,...(e.minutes!=null && {minutes:e.minutes})}),
        measure: (e, current) => {
          const source = { metricVersion: 1, sourceKey: "work", day: e.day };
          return [
            { ...source, metricId: "productivity.sessions", value: 1 },
            ...(current.task.study ? [{ ...source, metricId: "productivity.study-sessions", value: 1 }] : []),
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
    {
      id: "productivity.meeting",
      label: "Meeting",
      appliesTo: "event",
      captureCommand: "meeting",
      icon: "calendar",
      schemaVersion: 1,
      schema: z.strictObject({ agenda: agenda.schema.optional() }),
      initialData: {},
      editor: [{ fields: [agenda.field] }],
      extraction: {
        agenda: "List only topics the user explicitly wants to discuss, in their original order. Omit when absent.",
      },
      classification: {
        instructions:
          "Is this event a conversation with other people, online, by phone, or in person? Include team standups, one-on-ones, interviews, and client calls. Exclude solo focus blocks, deadlines, exams, and work to prepare for or follow up on a meeting.",
      },
      view: (_, data) => data,
    },
  ],
};
