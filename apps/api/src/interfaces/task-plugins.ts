import { goalType, type GoalSubtypeDefinition } from "./goals.ts";
import { z } from "zod";
import { readFieldValue } from "./subtype-field-values.ts";
export {
	fieldName,
	fieldGroupData,
	readFieldValue,
	readEditorValue,
} from "./subtype-field-values.ts";
import { kind, task, type Task } from "./plan.ts";
import {
	actionDefinition,
	workflowDetails,
	type PluginWorkflow,
	type PluginData,
} from "./plugin-workflows.ts";
import { metricDefinition, type MetricDefinition } from "./plugin-reports.ts";
import { fitnessKind } from "./fitness-catalog.ts";

type PlannerKind = Task["kind"];
type SubtypeKinds = PlannerKind | readonly PlannerKind[] | undefined;
export function supportsKind(appliesTo: SubtypeKinds, kind: PlannerKind) {
	if (appliesTo === undefined) return kind === "task";
	return typeof appliesTo === "string" ? appliesTo === kind : appliesTo.includes(kind);
}
export function subtypeKinds(appliesTo: SubtypeKinds): readonly PlannerKind[] {
	return typeof appliesTo === "string" ? [appliesTo] : appliesTo ?? ["task"];
}

export const pluginId = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
export const subtypeId = z.string().regex(/^[a-z][a-z0-9-]{0,63}\.[a-z][a-z0-9-]{0,63}$/);
// The wire envelope carries an object. Each registered subtype validates its fields.
const subtypeData = z.record(z.string(), z.unknown());

export const taskSubtype = z.strictObject({
	typeId: subtypeId,
	schemaVersion: z.int().positive(),
	revision: z.uuid(),
	source: z.enum(["automatic", "manual"]),
	// A null payload records an explicit rejection.
	data: subtypeData.nullable(),
});

export const taskEmailProvenance = z.strictObject({
	provider: z.string(),
	subject: z.string(),
	sender: z.string(),
	evidence: z.string(),
	sourceUrl: z.string(),
	receivedAt: z.int().nonnegative(),
	role: z.enum(["created", "amended"]),
});
export type TaskEmailProvenance = z.infer<typeof taskEmailProvenance>;

export const taskDetails = z.strictObject({
  wearable:z.object({activity:z.string(), exercise: z.object({id:z.string(), label:z.string(), kind:fitnessKind}).optional(), start:z.string(), minutes:z.number(), elapsedMinutes:z.number(), km:z.number().nullable(), origin:z.enum(["created","matched"]).optional(), metricSource:z.enum(["wearable","manual"]).optional()}).optional(),
	emailProvenance: z.array(taskEmailProvenance).optional(),
	task,
	subtypes: z.array(taskSubtype),
	workflows: z.array(workflowDetails).optional(),
	extracting: z.boolean().optional(),
	classification: z.enum(["idle", "pending", "failed"]),
  classificationResumeAt: z.int().optional(),
	lastClassification: z
		.strictObject({
			checkedAt: z.iso.datetime(),
			evaluated: z.array(subtypeId),
			matched: z.array(subtypeId),
		})
		.optional(),
});

export const writeTaskSubtype = z.strictObject({
	revision: z.uuid().nullable(),
	data: subtypeData.nullable(),
});

const fieldKey = z.string().regex(/^[a-z][a-zA-Z0-9]*$/);
export const taskTypeIcon = z.enum(["tag", "utensils", "book", "calendar", "card", "activity"]);
export type TaskTypeIconName = z.infer<typeof taskTypeIcon>;
const prompt = z.strictObject({
	id: pluginId,
	field: z.string().regex(/^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)?$/),
	label: z.string().min(1),
	trigger: z.enum(["task.open", "task.completed"]),
});
export const eligibleTaskPrompt = prompt.extend({
	workflowAction: z.string().optional(),
	id: z.string(),
	typeId: subtypeId,
});
export type EligibleTaskPrompt = z.infer<typeof eligibleTaskPrompt>;
const field = { key: fieldKey, label: z.string(), inlayLabel: z.string().min(1).optional() };
const subtypeField = z.discriminatedUnion("kind", [
	z.strictObject({ ...field, kind: z.literal("text"), maxLength:z.int().positive(), suggestions: z.array(z.string().min(1)).optional() }),
	z.strictObject({ ...field, kind: z.literal("choice"), options:z.array(z.string().min(1)).min(1), defaultSetting: fieldKey.optional() }),
	z.strictObject({
		...field,
		kind: z.literal("text-list"),
		maxItems: z.int().positive(),
		maxLength: z.int().positive(),
	}),
	z.strictObject({ ...field, kind: z.literal("number"), min: z.number() }),
]);
const subtypeEditor = z.array(
	z.strictObject({
		key: fieldKey.optional(),
		label: z.string().optional(),
		requiredTogether: z.boolean().optional(),
		fields: z.array(subtypeField),
	}),
);

const pluginSetting = z.strictObject({
  key: fieldKey, label: z.string().min(1), kind: z.literal("choice"),
  options: z.array(z.string().min(1)).min(1), defaultValue: z.string().min(1),
});
export const pluginInstallation = z.strictObject({
	id: pluginId,
	settings: z.array(pluginSetting.extend({ value: z.string() })).optional(),
	label: z.string(),
	description: z.string().optional(),
	metrics: z.array(metricDefinition).optional(),
	goalSubtypes: z.array(goalType).optional(),
	facts: z
		.array(
			z.strictObject({
				id: subtypeId,
				version: z.int().positive(),
				scopes: z.array(z.enum(["task", "local-day"])),
			}),
		)
		.optional(),
	features: z
		.array(
			z.strictObject({
				id: subtypeId,
				label: z.string(),
				subtypeId,
				requires: z.strictObject({ id: subtypeId, version: z.int().positive() }),
				scope: z.enum(["task", "local-day"]),
			}),
		)
		.optional(),
	enabled: z.boolean(),
	subtypes: z.array(
		z.strictObject({
			id: subtypeId,
			label: z.string(),
			icon: taskTypeIcon.optional(),
			captureCommand: pluginId.optional(),
			captureAliases: z.array(pluginId).optional(),
			appliesTo: z.union([kind, z.array(kind).min(1).refine(kinds => new Set(kinds).size === kinds.length, "Duplicate primitive kind")]).optional(),
			captureTiming: z.literal("deadline").optional(),
			schemaVersion: z.int().positive(),
			classification: z
				.strictObject({ instructions: z.string().min(1), threshold: z.number().min(0).max(1) })
				.optional(),
			actions: z.array(actionDefinition.partial({ fields: true })).optional(),
			editor: subtypeEditor.optional(),
			prompts: z.array(prompt).optional(),
			initialData: subtypeData.optional(),
		}),
	),
});
export const pluginInstallations = z.array(pluginInstallation);
export const writePluginInstallation = z.strictObject({ enabled: z.boolean() });

export type TaskSubtype = z.infer<typeof taskSubtype>;
export type TaskDetails = z.infer<typeof taskDetails>;
export type WriteTaskSubtype = z.infer<typeof writeTaskSubtype>;
export type TaskPluginInstallation = z.infer<typeof pluginInstallation>;
export type TaskSubtypeEditor = z.infer<typeof subtypeEditor>;

/** Prompts describe missing fields. Recompute against the latest task so arrival order is irrelevant. */
export function eligibleTaskPrompts(
	details: Pick<TaskDetails, "task" | "subtypes">,
	installations: readonly TaskPluginInstallation[],
	skipped?: ReadonlySet<string>,
): EligibleTaskPrompt[] {
	if (details.task.status === "cancelled") return [];
	const active = new Map(details.subtypes.map((s) => [s.typeId, s]));
	const trigger = details.task.completed ? "task.completed" : "task.open";
	const result: EligibleTaskPrompt[] = [];
	for (const plugin of installations) {
		if (!plugin.enabled) continue;
		for (const type of plugin.subtypes) {
			const subtype = active.get(type.id);
			if (!subtype?.data || subtype.schemaVersion !== type.schemaVersion) continue;
			for (const prompt of type.prompts ?? []) {
				const id = type.id + "." + prompt.id;
				if (prompt.trigger !== trigger || skipped?.has(id)) continue;
				const value = readFieldValue(subtype.data, prompt.field);
				if (value == null || value === "" || (Array.isArray(value) && !value.length))
					result.push({ ...prompt, id, typeId: type.id });
			}
		}
	}
	return result;
}

export interface TaskSubtypeDefinition<Data extends NonNullable<TaskSubtype["data"]>, View> {
	readonly id: string;
	readonly label: string;
	readonly icon?: TaskTypeIconName;
	readonly captureCommand?: string;
	readonly captureAliases?: Readonly<Record<string, Partial<Data>>>;
	readonly schemaVersion: number;
	readonly schema: z.ZodType<Data>;
	readonly initialData: Data;
	/** The first kind is the default for the subtype’s slash command. */
	readonly appliesTo?: PlannerKind | readonly PlannerKind[];
	readonly captureTiming?: "deadline";
	readonly fromTitle?: (text: string) => Partial<Data>;
	readonly extraction?: Readonly<Record<string, string>>;
	readonly classification: { readonly instructions: string };
	readonly editor?: TaskSubtypeEditor;
	readonly prompts?: z.infer<typeof prompt>[];
	readonly workflow?: PluginWorkflow<Data>;
	readonly migrations?: Record<number, (data: PluginData, titles: readonly string[]) => PluginData>;
	view(task: Task, data: Data): View;
}

export interface ConnectorFactValues {
  "google-health.workout": import("./connectors.ts").RecordedWorkout;
}
export type ConnectorSubscription = {
  [F in keyof ConnectorFactValues]: {
    fact: F;
    version: 1;
    subtypeId: string;
    describe(record: ConnectorFactValues[F]): {
      /** Defaults to the normal classifier on plugin-generated creates and renames. */
      classify?: boolean;
      title: string;
      data: PluginData;
      matches: (label: string, plannedActivity?: string) => boolean;
      matchesPlainTask?: (title: string) => boolean;
    };
  };
}[keyof ConnectorFactValues];
export interface TaskPlugin {
  readonly settings?: readonly z.infer<typeof pluginSetting>[];
  readonly subscriptions?: readonly ConnectorSubscription[];
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	readonly metrics?: readonly MetricDefinition[];
  overview?(): readonly {metricId:string; average?:boolean; label?:string}[];
	readonly goalSubtypes?: readonly GoalSubtypeDefinition[];
	readonly subtypes: readonly TaskSubtypeDefinition<NonNullable<TaskSubtype["data"]>, unknown>[];
	readonly facts?: readonly PluginFact[];
	readonly features?: readonly PluginFeature[];
}

export type FactScope =
	| { kind: "task"; taskId: string }
	| { kind: "local-day"; day: string; timeZone: string };

export interface PluginFactRef {
	readonly id: string;
	readonly version: number;
}

export interface PluginFact extends PluginFactRef {
	readonly scopes: readonly FactScope["kind"][];
}

/** A contextual action on one subtype that displays a permissioned fact from a peer. */
export interface PluginFeature {
	readonly id: string;
	readonly label: string;
	readonly subtypeId: string;
	readonly requires: PluginFactRef;
	readonly scope: FactScope["kind"];
}

export type PluginFactRecord = { id: string; scope: FactScope; value: unknown };

/** Bound to a single planner. An absent grant or reader leaves the feature unavailable. */
export interface PluginFactAccess {
	grantEpoch(consumer: string, fact: PluginFact, scope: FactScope): string | undefined;
	reader(
		fact: PluginFact,
	): ((scope: FactScope) => Promise<readonly PluginFactRecord[]>) | undefined;
}

export function asTaskSubtype<Data extends NonNullable<TaskSubtype["data"]>, View>(
	details: TaskDetails,
	definition: TaskSubtypeDefinition<Data, View>,
): View | undefined {
	const subtype = details.subtypes.find(({ typeId }) => typeId === definition.id);
	if (!subtype?.data || subtype.schemaVersion !== definition.schemaVersion) return;
	const data = definition.schema.safeParse(subtype.data);
	if (data.success) return definition.view(details.task, data.data);
}
