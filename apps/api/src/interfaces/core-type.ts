import { z } from "zod";

import type { Task, CreateTask, PatchTask } from "./plan.ts";
import type { GoalConfig, GoalRecord } from "./goals.ts";
import type { PluginData } from "./plugin-workflows.ts";

export const maxRawInputLength = 4000;
export const rawInput = z
  .string()
  .max(maxRawInputLength)
  .regex(/\S/)
  .describe("Original user input before deriving the display title or fields.");

export type TaskTiming = Partial<
  Pick<Task, "tags" | "inferredTags" | "schedule" | "durationMinutes" | "due" | "reminder" | "meeting" | "recurrence">
> & { backlog?: boolean; study?: boolean; prerequisiteTitles?: string[] };
export type TaskOutline = { title: string; children: string[] };

export interface CoreFields {
  task: TaskTiming & { outline?: TaskOutline };
  event: TaskTiming & { outline?: never };
  goal: Partial<Pick<GoalRecord, "targetDate" | "nextCheckIn">>;
}
export const coreKind = z.enum(["task", "event", "goal"]);
export type CoreKind = z.infer<typeof coreKind>;

export class CoreInput<K extends CoreKind> {
  private readonly kind: K;
  private readonly text: string;
  constructor(kind: K, text: string) {
    this.kind = kind;
    this.text = text;
  }
  type(): K {
    return this.kind;
  }
  raw(): string {
    return this.text;
  }
}

export interface ParsedSubtype<K extends CoreKind> {
  typeId: string;
  data: K extends "goal" ? GoalConfig : PluginData;
}

export class CoreType<K extends CoreKind> extends CoreInput<K> {
  private readonly fields: CoreFields[K];
  private readonly attachments: readonly ParsedSubtype<K>[];
  constructor(
    input: CoreInput<K>,
    fields: CoreFields[K],
    attachments: readonly ParsedSubtype<K>[],
  ) {
    super(input.type(), input.raw());
    this.fields = fields;
    this.attachments = attachments;
  }
  coreParsed(): CoreFields[K] {
    return this.fields;
  }
  subtypes(): readonly ParsedSubtype<K>[] {
    return this.attachments;
  }
}

/** Durable inputs for replaying the extraction against the original capture context. */
export type CaptureChange =
  | { action: "create"; input: CreateTask; explicitTypeId?: string }
  | { action: "rename"; patch: PatchTask; extractCore?: boolean };
export type TaskCaptureContext = {
  revision: number;
  explicitRevision?: string;
  protectedFields?: (keyof Task)[];
  timeZone: string;
  referenceDate: string;
  defaultDate?: string;
} & CaptureChange;

export type GoalCaptureContext = {
  action: "goal";
  revision: string;
  referenceDate: string;
  extractTarget: boolean;
  extractCheckIn: boolean;
  classifySubtype: boolean;
};
