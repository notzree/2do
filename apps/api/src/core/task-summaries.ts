import {
  eligibleTaskPrompts,
  fieldName,
  readEditorValue,
  type TaskPluginInstallation,
  type TaskSubtype,
} from "../interfaces/task-plugins.ts";
import { recordedActivity, usesRecording } from "../plugins/recorded-activity.ts";
import type { TaskSummary } from "../interfaces/task-summaries.ts";
import { PlannerError } from "./planner.ts";
import type { TaskPlugins } from "./task-plugins.ts";

function fieldInlays(subtype: TaskSubtype, definition: TaskPluginInstallation["subtypes"][number]) {
  const inlays: TaskSummary["inlays"] = [];
  if (!subtype.data || subtype.schemaVersion !== definition.schemaVersion) return inlays;
  for (const group of definition.editor ?? []) {
    for (const field of group.fields) {
      if (!field.inlayLabel) continue;
      const value = readEditorValue(subtype.data, group, field);
      if (value === undefined || (Array.isArray(value) && !value.length)) continue;
      const text = !Array.isArray(value)
        ? String(value)
        : value.slice(0, 2).join(", ") + (value.length > 2 ? ` +${value.length - 2}` : "");
      inlays.push({
        typeId: subtype.typeId,
        field: fieldName(group, field),
        label: field.inlayLabel,
        value: text,
      });
    }
  }
  return inlays;
}

// Reuse the deadlines in the normal summary read. No background sweep or idle timer.
const overdueGraceMs = 2 * 60_000;

export class TaskSummaries {
  private nextAlarmCheck = 0;
  constructor(private readonly plugins: TaskPlugins, private readonly repairAlarm?: () => Promise<void>) {}

  async read(ids: string[]): Promise<TaskSummary[]> {
    const { summaries, oldest } = this.project(ids);
    const now = Date.now();
    if (this.repairAlarm && oldest?.due != null && now - oldest.due >= overdueGraceMs && now >= this.nextAlarmCheck) {
      this.nextAlarmCheck = now + overdueGraceMs;
      console.warn({ event: "task_classification_overdue", overdueMs: now - oldest.due, attempts: oldest.attempts });
      await this.repairAlarm();
    }
    return summaries;
  }

  private project(ids: string[]) {
    const installations = this.plugins.manifestsWithState().filter((p) => p.enabled);
    const definitions = new Map(
      installations.flatMap((p) => p.subtypes.map((t) => [t.id, t] as const)),
    );
    const extracting = this.plugins.db.extracting(ids);
    const rows = this.plugins.db.summaryRows(ids, new Set(definitions.keys()));
    const wearables = definitions.has("fitness.activity")
      ? this.plugins.db.wearables(ids)
      : undefined;
    const resumeAt = rows.some(row => row.classification === "pending") ? this.plugins.db.captureResumeAt() : undefined;
    let oldest: {due: number; attempts: number | null} | undefined;
    const summaries: TaskSummary[] = rows.map(({ task, classification, due, attempts, subtypes, skipped }) => {
      if (!resumeAt && due != null && (!oldest || due < oldest.due)) oldest = { due, attempts };
      const active = subtypes.map(({ subtype }) => subtype);
      const wearable = wearables?.get(task.id);
      const statuses = new Map(
        subtypes.map(({ subtype, state }) => [
          subtype.typeId,
          this.plugins.workflows.summary(subtype, state, task),
        ]),
      );
      const recording =
        wearable && usesRecording(wearable, statuses.get("fitness.activity")?.status)
          ? recordedActivity(wearable)
          : undefined;
      return {
        id: task.id,
        revision: task.revision,
        ...(extracting.has(task.id) && { extracting: true }),
        classification,
        ...(resumeAt && classification === "pending" && { classificationResumeAt: resumeAt }),
        types: subtypes.map(({ subtype }) => ({
          typeId: subtype.typeId,
          source: subtype.source,
          label: definitions.get(subtype.typeId)!.label,
          icon: definitions.get(subtype.typeId)!.icon,
          status:
            subtype.typeId === "fitness.activity" && recording
              ? "Recorded"
              : statuses.get(subtype.typeId)?.status,
        })),
        inlays: active.flatMap((s) =>
          recording && s.typeId === "fitness.activity"
            ? [
                {
                  typeId: s.typeId,
                  field: "recording",
                  label: "Fitbit",
                  value: recording.summary,
                },
              ]
            : fieldInlays(s, definitions.get(s.typeId)!),
        ),
        prompts: [...eligibleTaskPrompts({ task, subtypes: active }, installations), ...active.flatMap(({typeId}) => {
          const detail = statuses.get(typeId)?.detail;
          return detail ? [{id:[typeId,detail.action,detail.field].join("."),typeId, label:detail.label,
            field:detail.field,workflowAction:detail.action,trigger:"task.completed" as const}] : [];
        })].map((prompt) => ({
          ...prompt,
          skipped: skipped?.has(prompt.id) ?? false,
        })),
      };
    });
    return { summaries, oldest };
  }

  setSkipped(taskId: string, promptId: string, skipped: boolean) {
    this.plugins.db.transaction(() => {
      const [summary] = this.project([taskId]).summaries;
      if (!summary || !summary.prompts.some((p) => p.id === promptId))
        throw new PlannerError(404, "Task prompt is unavailable");
      this.plugins.db.setPromptSkipped(taskId, promptId, skipped);
    });
  }
}
