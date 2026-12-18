import { goalType, type GoalSubtypeDefinition } from "../interfaces/goals.ts";
import type { SqliteTaskPluginDatabase } from "../db/task-plugins.ts";
import type { PlannerDatabase } from "../interfaces/database.ts";
import type { CoreKind } from "../interfaces/core-type.ts";
import type { ClassificationCandidate } from "../interfaces/core-classifier.ts";
import type { Task } from "../interfaces/plan.ts";
import {
	pluginId,
	subtypeKinds,
	supportsKind,
	subtypeId,
	type FactScope,
	type PluginFactRecord,
	type PluginFactAccess,
	type PluginFeature,
	type TaskDetails,
	type TaskPlugin,
	type TaskSubtype,
	type TaskSubtypeDefinition,
	type WriteTaskSubtype,
} from "../interfaces/task-plugins.ts";
import { fieldName, fieldGroupData } from "../interfaces/subtype-field-values.ts";
import { PlannerError } from "./planner.ts";
import { PluginWorkflows } from "./plugin-workflows.ts";
import { validateSubtypeDefinition, describeSubtype } from "../interfaces/plugin-fields.ts";
import {
	actionDefinition,
	actionInputSchema,
	type EffectHandler,
} from "../interfaces/plugin-workflows.ts";
import { metricDefinition } from "../interfaces/plugin-reports.ts";
import { pluginInstallation, type TaskPluginInstallation } from "../interfaces/task-plugins.ts";

type Definition = TaskSubtypeDefinition<NonNullable<TaskSubtype["data"]>, unknown>;

function featureScope(
	kind: FactScope["kind"],
	task: Task,
	timeZone?: string,
): FactScope | undefined {
	if (kind === "task") return { kind, taskId: task.id };
	if (!task.schedule || !timeZone) return;
	const day =
		task.schedule.type === "day"
			? task.schedule.date
			: new Intl.DateTimeFormat("en-CA", {
					timeZone,
					year: "numeric",
					month: "2-digit",
					day: "2-digit",
				}).format(new Date(task.schedule.start));
	return { kind, day, timeZone };
}

function sameScope(a: FactScope, b: FactScope): boolean {
	if (a.kind === "task") return b.kind === "task" && a.taskId === b.taskId;
	return b.kind === "local-day" && a.day === b.day && a.timeZone === b.timeZone;
}

interface DefinitionsByKind {
	task: Definition;
	event: Definition;
	goal: GoalSubtypeDefinition;
}
type RegisteredCandidate<K extends CoreKind> = ClassificationCandidate & {
	pluginId: string;
	definition: DefinitionsByKind[K];
};

export class TaskPlugins {
	readonly workflows: PluginWorkflows;
	private readonly classifierTypes: {[K in CoreKind]: RegisteredCandidate<K>[]} = { task: [], event: [], goal: [] };
	private readonly goalDefinitions = new Map<string, GoalSubtypeDefinition>();

	enabledGoalType(id: string) {
		return this.db.installations().has(id.split(".")[0]) ? this.goalDefinitions.get(id) : undefined;
	}
	private readonly types = new Map<string, { pluginId: string; definition: Definition }>();
	private readonly plugins = new Map<string, TaskPlugin>();
	private readonly features = new Map<string, { consumer: string; feature: PluginFeature }>();
	private readonly manifests: TaskPluginInstallation[] = [];

	constructor(
		private readonly planner: Pick<PlannerDatabase, "task" | "transaction">,
		readonly db: SqliteTaskPluginDatabase,
		plugins: readonly TaskPlugin[],
		private readonly factAccess?: PluginFactAccess,
		effects: ReadonlyMap<string, EffectHandler> = new Map(),
		readonly extractTitle?: (task: Task, definition: Definition, subtype: TaskSubtype, text: string) => void,
	) {
		const metrics = new Map<string, number>();
		this.workflows = new PluginWorkflows(planner, db, this.types, effects, metrics);
		for (const plugin of plugins) {
			pluginId.parse(plugin.id);
			if (this.plugins.has(plugin.id)) throw new Error("Duplicate task plugin " + plugin.id);
			this.plugins.set(plugin.id, plugin);
      const settingKeys = new Set<string>();
      for (const setting of plugin.settings ?? []) {
        if (settingKeys.has(setting.key) || !setting.options.includes(setting.defaultValue))
          throw new Error("Invalid plugin setting " + plugin.id + "." + setting.key);
        settingKeys.add(setting.key);
      }
      for(const subscription of plugin.subscriptions ?? []) {
        if(!plugin.subtypes.some(subtype=>subtype.id===subscription.subtypeId) || subscription.version!==1) throw new Error("Invalid connector subscription for "+plugin.id);
      }
			for (const metric of plugin.metrics ?? []) {
				metricDefinition.parse(metric);
				if (!metric.id.startsWith(plugin.id + ".") || metrics.has(metric.id))
					throw new Error("Invalid or duplicate metric " + metric.id);
				metrics.set(metric.id, metric.version);
			}
			for (const definition of plugin.goalSubtypes ?? []) {
				if (!definition.id.startsWith(plugin.id + ".") || this.goalDefinitions.has(definition.id) ||
					definition.metrics.some(id => !plugin.metrics?.some(m => m.id === id)))
					throw new Error("Invalid goal subtype " + definition.id);
				this.goalDefinitions.set(definition.id, definition);
				if (definition.classification) this.classifierTypes.goal.push({pluginId: plugin.id,
					definition, typeId: definition.id, instructions: definition.classification.instructions});
			}
			const factIds = new Set<string>();
			for (const fact of plugin.facts ?? []) {
				subtypeId.parse(fact.id);
				if (
					!fact.id.startsWith(plugin.id + ".") ||
					factIds.has(fact.id) ||
					!Number.isSafeInteger(fact.version) ||
					fact.version < 1
				)
					throw new Error("Invalid or duplicate fact " + fact.id);
				factIds.add(fact.id);
			}
			for (const definition of plugin.subtypes) {
				validateSubtypeDefinition(definition);
        for (const field of (definition.editor ?? []).flatMap(group => group.fields)) {
          if (field.kind !== "choice" || !field.defaultSetting) continue;
          const setting = plugin.settings?.find(setting => setting.key === field.defaultSetting);
          if (!setting || !setting.options.every(option => field.options.includes(option)))
            throw new Error("Incompatible default setting for " + definition.id + "." + field.key);
        }
				if (definition.workflow) {
					const flow = definition.workflow;
					if (!Number.isSafeInteger(flow.version) || flow.version < 1)
						throw new Error("Invalid workflow version");
					flow.schema.parse(flow.initial);
					const ids = new Set<string>();
					for (const command of flow.commands) {
						actionInputSchema(actionDefinition.parse(command));
						if (ids.has(command.id)) throw new Error("Duplicate workflow command " + command.id);
						ids.add(command.id);
					}
				}
				subtypeId.parse(definition.id);
				if (definition.captureCommand !== undefined) pluginId.parse(definition.captureCommand);
				if (!definition.id.startsWith(plugin.id + ".") || this.types.has(definition.id)) {
					throw new Error("Invalid or duplicate task subtype " + definition.id);
				}
				this.types.set(definition.id, { pluginId: plugin.id, definition });
				for (const kind of subtypeKinds(definition.appliesTo))
					this.classifierTypes[kind].push({pluginId: plugin.id, definition, typeId: definition.id, instructions: definition.classification.instructions});
			}
			for (const feature of plugin.features ?? []) {
				subtypeId.parse(feature.id);
				subtypeId.parse(feature.requires.id);
				if (
					!feature.id.startsWith(plugin.id + ".") ||
					this.features.has(feature.id) ||
					this.types.get(feature.subtypeId)?.pluginId !== plugin.id ||
					!Number.isSafeInteger(feature.requires.version) ||
					feature.requires.version < 1
				)
					throw new Error("Invalid or duplicate feature " + feature.id);
				this.features.set(feature.id, { consumer: plugin.id, feature });
			}
			this.manifests.push(
				pluginInstallation.parse({
					id: plugin.id,
					label: plugin.label,
					description: plugin.description,
					settings: plugin.settings?.map(setting => ({...setting, value: setting.defaultValue})),
					metrics: plugin.metrics,
					goalSubtypes: plugin.goalSubtypes?.map(({ id, label, version, fields }) => goalType.parse({ id, label, version, fields })),
					facts: plugin.facts,
					enabled: false,
					features: plugin.features?.map(({ requires, ...feature }) => ({
						...feature,
						requires: { id: requires.id, version: requires.version },
					})),
					subtypes: plugin.subtypes.map(describeSubtype),
				}),
			);
		}
	}

  connectorSubscriptions(fact: import("../interfaces/task-plugins.ts").ConnectorSubscription["fact"], version:number, grants:ReadonlyMap<string,string>) {
    const installed=this.db.installations();
    return [...this.plugins.values()].flatMap(p=>installed.has(p.id) && installed.get(p.id)===grants.get(p.id)
      ? (p.subscriptions ?? []).filter(s=>s.fact===fact && s.version===version) : []);
  }
	overview() {
    const enabled=this.db.installations();
    return [...this.plugins.values()].filter(p=>enabled.has(p.id)).flatMap(p=>
      (p.overview?.() ?? (p.metrics ?? []).map(metric=>({metricId:metric.id,average:false,label:metric.label})))
        .flatMap(card=>{const metric=p.metrics?.find(m=>m.id===card.metricId);return metric?[{group:p.label,metric,average:card.average,label:card.label}]:[];}));
  }
  manifestsWithState(): TaskPluginInstallation[] {
    const enabled = this.db.installations();
    return this.manifests.map(plugin => ({...plugin, enabled: enabled.has(plugin.id)}));
  }

  installations(): TaskPluginInstallation[] {
    return this.manifestsWithState().map(plugin => {
      const settings = this.settingValues(plugin.id);
      return {
        ...plugin,
        settings: plugin.settings?.map(setting => ({...setting, value: settings[setting.key]})),
        subtypes: plugin.subtypes.map(type => ({
          ...type,
          editor: type.editor?.map(group => ({
            ...group, fields: group.fields.map(field => field.kind === "text" && field.suggestions
              ? { ...field, suggestions: [...field.suggestions, ...this.db.fieldOptions(type.id, fieldName(group, field))] }
              : field),
          })),
        })),
      };
    });
	}

  private settingValues(id: string): Record<string, string> {
    const definitions = this.plugins.get(id)?.settings;
    if (!definitions?.length) return {};
    const saved = this.db.savedSettings(id);
    return Object.fromEntries(definitions.map(s => [s.key, saved.get(s.key) ?? s.defaultValue]));
  }

  setSetting(id: string, key: string, value: string) {
    const setting = this.plugins.get(id)?.settings?.find(s => s.key === key);
    if (!setting) throw new PlannerError(404, "Plugin setting not found");
    if (!setting.options.includes(value)) throw new PlannerError(400, "Choose a supported " + setting.label.toLowerCase());
    this.db.setSetting(id, key, value);
    return this.installations().find(plugin => plugin.id === id)!;
  }

	private activeFeatures(id: string, timeZone?: string) {
		const access = this.factAccess;
		if (!access || !this.features.size) return [];
		const details = this.details(id);
		const installed = this.db.installations();
		return [...this.features.values()].flatMap(({ consumer, feature }) => {
			const host = this.types.get(feature.subtypeId)?.definition;
			if (
				!details.subtypes.some(
					(s) =>
						s.typeId === feature.subtypeId && s.data && s.schemaVersion === host?.schemaVersion,
				)
			)
				return [];
			const provider = feature.requires.id.split(".")[0];
			const consumerEpoch = installed.get(consumer);
			const providerEpoch = installed.get(provider);
			const fact = this.plugins
				.get(provider)
				?.facts?.find(
					({ id, version }) => id === feature.requires.id && version === feature.requires.version,
				);
			if (!consumerEpoch || !providerEpoch || !fact?.scopes.includes(feature.scope)) return [];
			const scope = featureScope(feature.scope, details.task, timeZone);
			if (!scope) return [];
			const grant = access.grantEpoch(consumer, fact, scope);
			const read = grant && access.reader(fact);
			return read ? [{ feature, scope, consumerEpoch, providerEpoch, grant, read }] : [];
		});
	}

	featureActions(id: string, timeZone?: string) {
		return this.activeFeatures(id, timeZone).map(({ feature }) => ({
			id: feature.id,
			label: feature.label,
		}));
	}

	async runFeature(id: string, actionId: string, timeZone?: string): Promise<PluginFactRecord[]> {
		const find = () =>
			this.activeFeatures(id, timeZone).find(({ feature }) => feature.id === actionId);
		const action = find();
		if (!action) throw new PlannerError(404, "Plugin action unavailable");
		const records = await action.read(action.scope);
		const current = find();
		if (
			!current ||
			!sameScope(current.scope, action.scope) ||
			current.grant !== action.grant ||
			current.consumerEpoch !== action.consumerEpoch ||
			current.providerEpoch !== action.providerEpoch
		)
			throw new PlannerError(409, "Plugin action changed while its facts were loading");
		const byId = new Map<string, PluginFactRecord>();
		for (const record of records) {
			if (sameScope(record.scope, action.scope)) byId.set(record.id, record);
		}
		return [...byId.values()];
	}

	setEnabled(id: string, enabled: boolean) {
		const plugin = this.plugins.get(id);
		if (!plugin) throw new PlannerError(404, "Task plugin not found");
		this.planner.transaction(() => {
			if (!this.db.setEnabled(id, enabled)) return;
			this.workflows.installation(
				plugin.subtypes.map((d) => d.id),
				this.db.installations().get(id),
			);
			if (!enabled) return;
			const enabledTypeIds = this.enabledTypes().map(({ definition }) => definition.id);
			for (const definition of plugin.subtypes) {
				const peers = enabledTypeIds.filter((typeId) => typeId !== definition.id);
				for (const taskId of this.db.automaticToRecheck(definition.id, peers))
					this.db.requestClassification(taskId, Date.now());
			}
		});
		return this.installations().find((installation) => installation.id === id)!;
	}

	candidatesFor<K extends CoreKind>(kind: K): Array<RegisteredCandidate<K> & {epoch:string}> {
		const enabled = this.db.installations();
		return this.classifierTypes[kind].flatMap(candidate => {
			const epoch = enabled.get(candidate.pluginId);
			return epoch ? [{...candidate, epoch}] : [];
		});
	}

	enabledTypes(kind?: Task["kind"]) {
		const installations = this.db.installations();
		return Array.from(this.types.values()).flatMap(({ pluginId, definition }) => {
			const epoch = installations.get(pluginId);
			return epoch && (!kind || supportsKind(definition.appliesTo, kind)) ? [{ definition, epoch }] : [];
		});
	}

	private getTask(id: string) {
		const task = this.planner.task(id);
		if (!task) throw new PlannerError(404, "Task not found");
		return task;
	}

	details(id: string): TaskDetails {
		const task = this.getTask(id);
		const enabled = new Map(
			this.enabledTypes().map(({ definition, epoch }) => [definition.id, epoch]),
		);
		const subtypes = this.db.subtypes(id, task.title).filter(({ typeId }) => enabled.has(typeId));
		const wearable = enabled.has("fitness.activity") ? this.db.wearables([id]).get(id) : undefined;
		const workflows = subtypes.flatMap(
			(s) => this.workflows.describe(task, s, enabled.get(s.typeId)!, wearable, this.settingValues(s.typeId.split(".")[0])) ?? [],
		);
    const classification = this.db.classification(id);
    const resumeAt = classification === "pending" ? this.db.captureResumeAt() : undefined;
		return {
			task,
			subtypes,
			...(workflows.length ? { workflows } : {}),
      ...(wearable && { wearable }),
			classification,
      ...(resumeAt && { classificationResumeAt: resumeAt }),
			...(this.db.extracting([id]).has(id) && { extracting: true }),
			lastClassification: this.db.lastResult(id, task.title, enabled),
		};
	}

  inheritTypes(source:Task,target:Task) {
    const types=this.db.subtypes(source.id, source.title);
    const existing=new Set(this.db.storedTypes(target.id).map(row=>row.typeId));
    for(const {definition} of this.enabledTypes(target.kind)){
      const record=types.find(r=>r.typeId===definition.id);
      if(!record || existing.has(definition.id) || record.schemaVersion!==definition.schemaVersion)continue;
      // Occurrences start with fresh workflow state. Confirmed logs and wearable measurements
      // stay attached to the instance where the user recorded them.
      this.store(target.id,definition,record.source,record.data===null?null:{...definition.initialData,...definition.fromTitle?.(target.title)},record.source==="automatic"?target.title:null);
    }
  }

	changeKind(previous: Task, kind: Task["kind"]) {
		for (const subtype of this.db.subtypes(previous.id, previous.title)) {
			if (!subtype.data || supportsKind(this.types.get(subtype.typeId)?.definition.appliesTo, kind)) continue;
			if (subtype.source === "manual")
				throw new PlannerError(409, "Remove the attached subtype before changing the item kind.");
			this.removeAutomatic(previous, subtype.typeId);
		}
	}

	captureKind(typeId?: string, preferred?: Task["kind"]) {
		if (!typeId) return preferred;
		const kinds = subtypeKinds(this.types.get(typeId)?.definition.appliesTo);
		return preferred && kinds.includes(preferred) ? preferred : kinds[0];
	}

	captureTiming(typeId?: string) {
		return typeId ? this.types.get(typeId)?.definition.captureTiming : undefined;
	}

	attachAtCapture(id: string, typeId: string, rawInput?: string, alias?:string, deferExtraction = false) {
		const definition = this.types.get(typeId)?.definition;
		if (!definition?.captureCommand)
			throw new PlannerError(404, "Task capture command unavailable");
		const task = this.getTask(id);
		if (alias && !Object.hasOwn(definition.captureAliases ?? {},alias)) throw new PlannerError(409,"Capture shortcut unavailable.");
		const data = { ...definition.initialData, ...(!deferExtraction && definition.fromTitle?.(rawInput ?? task.title)), ...(alias && definition.captureAliases?.[alias]) };
		const record = this.write(id, typeId, { revision: null, data });
		if (deferExtraction) this.db.bindManualCapture(id, record.revision);
		else this.extractTitle?.(task, definition, record, rawInput ?? task.title);
		return record;
	}

	write(id: string, typeId: string, input: WriteTaskSubtype) {
		return this.planner.transaction(() => {
			const task = this.getTask(id);
			const type = this.types.get(typeId);
			if (!type || !this.db.installations().has(type.pluginId)) {
				throw new PlannerError(404, "Enabled task subtype not found");
			}
			const current = this.db.subtypes(id, task.title).find((subtype) => subtype.typeId === typeId);
			if ((current?.revision ?? null) !== input.revision) {
				throw new PlannerError(409, "This task subtype changed. Reload its details and try again.");
			}
			return this.store(id, type.definition, "manual", input.data);
		});
	}

  private prepareFields(definition: Definition, data: NonNullable<TaskSubtype["data"]>, task: Task, previous: TaskSubtype | undefined) {
    const input = { ...data };
    for (const group of definition.editor ?? []) {
      const target = group.key ? { ...fieldGroupData(input, group.key) } : input;
      for (const field of group.fields) {
        if (field.kind === "choice" && field.defaultSetting && !previous?.data && target[field.key] === undefined) {
          const inferred = definition.fromTitle?.(task.rawInput ?? task.title);
          const supplied = inferred && fieldGroupData(inferred, group.key)?.[field.key];
          target[field.key] = supplied ?? this.settingValues(definition.id.split(".")[0])[field.defaultSetting];
        }
        if (field.kind !== "text" || !field.suggestions || typeof target[field.key] !== "string") continue;
        const label = (target[field.key] as string).trim();
        if (!label || label.length > field.maxLength) continue; // The schema returns the field error.
        if (previous?.data && label === fieldGroupData(previous.data, group.key)?.[field.key]) continue;
        const normalized = label.normalize("NFKC").toLowerCase();
        target[field.key] = field.suggestions.find(option => option.normalize("NFKC").toLowerCase() === normalized)
          ?? this.db.rememberOption(definition.id, fieldName(group, field), label);
      }
      if (group.key && Object.keys(target).length) input[group.key] = target;
    }
    return definition.schema.parse(input);
  }

	store(
		id: string,
		definition: Definition,
		source: TaskSubtype["source"],
		data: TaskSubtype["data"],
		classifiedTitle: string | null = null,
	) {
		const subtype: TaskSubtype = {
			typeId: definition.id,
			schemaVersion: definition.schemaVersion,
			revision: crypto.randomUUID(),
			source,
			data,
		};
		return this.planner.transaction(() => {
			const stored = this.db.storedTypes(id).find((row) => row.typeId === definition.id);
			if (stored && stored.version !== definition.schemaVersion)
				throw new PlannerError(409, "This subtype needs a compatible version before editing.");
			const task = this.getTask(id);
			if (data !== null && !supportsKind(definition.appliesTo, task.kind))
				throw new PlannerError(409, "This subtype belongs to a different kind of planner item.");
			const previous = this.db.subtypes(id, task.title).find((s) => s.typeId === definition.id);
			if (subtype.data) subtype.data = this.prepareFields(definition, subtype.data, task, previous);
			this.db.putSubtype(id, subtype, classifiedTitle);
			this.workflows.changed(definition.id, task, subtype, task, previous);
			return subtype;
		});
	}

	removeAutomatic(task: Task, typeId: string) {
		const previous = this.db.subtypes(task.id, task.title).find((s) => s.typeId === typeId);
		this.db.removeAutomatic(task.id, typeId);
		if (previous?.source === "automatic")
			this.workflows.changed(typeId, task, undefined, task, previous);
	}
}
