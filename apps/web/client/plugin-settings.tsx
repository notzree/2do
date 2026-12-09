import { SuggestedInput } from "./suggested-input.tsx";
import { useMutation } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import type { TaskPluginInstallation } from "@2do/api/task-plugins";
import { notebookCommands } from "./commands.ts";
import { setTaskPluginEnabled, setTaskPluginSetting, useTaskPlugins } from "./task-plugin-api.ts";
import { TaskTypeIcon } from "./task-type-icon.tsx";
import { FitnessCatalogSettings } from "./fitness-catalog-settings.tsx";

type Subtype = TaskPluginInstallation["subtypes"][number];

const scopeLabel = { task: "the same task", "local-day": "the same day" };

function factLabel(id: string, catalog: TaskPluginInstallation[]) {
  const [provider, ...parts] = id.split(".");
  const label = (parts.join(" ") || provider).replace(/[-_]/g, " ");
  const plugin = catalog.find(entry => entry.id === provider)?.label
    ?? provider.charAt(0).toUpperCase() + provider.slice(1);
  return label.charAt(0).toUpperCase() + label.slice(1) + " (" + plugin + ")";
}

function SubtypeCapabilities({ subtype, commands }: { subtype: Subtype; commands: string[] }) {
  const fields = subtype.editor?.flatMap((group) =>
    group.fields.map((field) => field.inlayLabel ?? field.label),
  );
  return (
    <section className="plugin-subtype">
      <h3>
        <TaskTypeIcon icon={subtype.icon} size={16} />
        {subtype.label}
      </h3>
      <dl className="plugin-capabilities">
        {commands.length > 0 && (
          <div>
            <dt>Capture command</dt>
            <dd>
              {commands.map(command => <code key={command}>/{command} </code>)}
            </dd>
          </div>
        )}
        {!!fields?.length && (
          <div>
            <dt>Fields</dt>
            <dd>{fields.join(", ")}</dd>
          </div>
        )}
        {!!subtype.prompts?.length && (
          <div>
            <dt>Prompts</dt>
            <dd>
              <ul>
                {subtype.prompts.map((prompt) => (
                  <li key={prompt.id}>
                    {prompt.label}
                    <small>
                      {prompt.trigger === "task.completed" ? "When completed" : "While open"}
                    </small>
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        )}
        {!!subtype.actions?.length && (
          <div>
            <dt>Actions</dt>
            <dd>
              <ul>
                {subtype.actions.map((action) => (
                  <li key={action.id}>
                    {action.label}
                    {!!action.fields?.length && (
                      <small>{action.fields.map((f) => f.label).join(", ")}</small>
                    )}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        )}
        {subtype.classification && (
          <div>
            <dt>Recognition</dt>
            <dd>Detected automatically in matching entries</dd>
          </div>
        )}
      </dl>
    </section>
  );
}

function PluginPreference({ setting, busy, save }: {
  setting: NonNullable<TaskPluginInstallation["settings"]>[number];
  busy: boolean; save: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const value = draft ?? setting.value;
  return <form className="plugin-preference" onSubmit={e => { e.preventDefault(); save(value); }}>
    <label>{setting.label}
      <SuggestedInput options={setting.options} required value={value} disabled={busy}
        onChange={e => setDraft(e.target.value)} />
    </label>
    <button type="submit" disabled={busy || value === setting.value}>Save</button>
  </form>;
}

function PluginSetting({
  plugin,
  catalog,
  update,
  openGoals,
  children,
}: {
  plugin: TaskPluginInstallation;
  catalog: TaskPluginInstallation[];
  openGoals?: (daily?: boolean) => void;
  children?: ReactNode;
  update: (value: TaskPluginInstallation) => void;
}) {
  const change = useMutation({
    mutationFn: (input: {enabled: boolean} | {key: string; value: string}) =>
      "enabled" in input ? setTaskPluginEnabled(plugin.id, input.enabled)
        : setTaskPluginSetting(plugin.id, input.key, input.value),
    onSuccess: update,
  });
  // Preview the exact shortcut that will be available if this plugin is enabled.
  const commands = notebookCommands(
    plugin.enabled
      ? catalog
      : catalog.map((p) => (p.id === plugin.id ? { ...p, enabled: true } : p)),
  );
  const { metrics, features, facts } = plugin;

  return (
    <article className="plugin-setting" aria-labelledby={"plugin-name-" + plugin.id}>
      <div className="plugin-setting-head">
        <div>
          <h2 id={"plugin-name-" + plugin.id}>{plugin.label}</h2>
          {plugin.description && <p>{plugin.description}</p>}
        </div>
        <label className="toggle plugin-toggle">
          <input
            type="checkbox"
            aria-label={"Enable " + plugin.label}
            checked={plugin.enabled}
            disabled={change.isPending}
            onChange={(e) => change.mutate({enabled: e.currentTarget.checked})}
          />
          <span aria-hidden="true" />
        </label>
      </div>
      {change.error && (
        <p className="error" role="alert">
          {change.error.message}
        </p>
      )}
      {plugin.settings?.map(setting => <PluginPreference key={setting.key + "/" + setting.value}
        busy={change.isPending} setting={setting} save={value => change.mutate({key: setting.key, value})} />)}
      {children}
      {plugin.subtypes.length > 0 && <details className="plugin-types">
        <summary>Task types and commands</summary>
        {plugin.subtypes.map((subtype) => (
          <SubtypeCapabilities
            key={subtype.id}
            subtype={subtype}
            commands={commands.flatMap(c=>c.kind==="typed" && c.typeId===subtype.id ? [c.name] : [])}
          />
        ))}
      </details>}
      {!!plugin.goalSubtypes?.length && <section className="plugin-metrics"><h3>Goal types</h3>
        <ul>{plugin.goalSubtypes.map(type=><li key={type.id}>{type.label}</li>)}</ul>
        {plugin.enabled && openGoals && <button onClick={() => openGoals()}>Manage goals</button>}
      </section>}
      {!!metrics?.length && (
        <section className="plugin-metrics">
          <h3>Metrics</h3>
          <ul>
            {metrics.map((metric) => (
              <li key={metric.id}>
                {metric.label} <small>{metric.unit}</small>
              </li>
            ))}
          </ul>
          {plugin.enabled && openGoals && (
            <button type="button" className="plugin-goals" onClick={() => openGoals(true)}>
              Manage daily goals
            </button>
          )}
        </section>
      )}
      {(!!facts?.length || !!features?.length) && (
        <details className="plugin-types">
          <summary>Data used across plugins</summary>
          <dl className="plugin-capabilities">
            {facts?.map(fact => (
              <div key={fact.id}>
                <dt>Can share</dt>
                <dd>{factLabel(fact.id, catalog)} · {fact.scopes.map(scope => scopeLabel[scope]).join(", ")}</dd>
              </div>
            ))}
            {features?.map(feature => (
              <div key={feature.id}>
                <dt>{feature.label}</dt>
                <dd>{factLabel(feature.requires.id, catalog)} · {scopeLabel[feature.scope]}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </article>
  );
}

export function PluginSettings({ openGoals }: { openGoals?: (daily?: boolean) => void }) {
  const { plugins, error, retry, update } = useTaskPlugins();
  return (
    <>
      <p className="plugin-intro">
        Disabling a plugin keeps its saved data.
      </p>
      {error && (
        <div>
          <p className="error" role="alert">
            {error}
          </p>
          <button type="button" onClick={retry}>
            Retry
          </button>
        </div>
      )}
      {!plugins && !error && <p role="status">Loading plugins…</p>}
      {plugins?.length === 0 && <p>No plugins are available.</p>}
      {plugins?.map((plugin) => (
        <PluginSetting
          key={plugin.id}
          plugin={plugin}
          catalog={plugins}
          update={update}
          openGoals={openGoals}
        >
          {plugin.id === "fitness" && plugin.enabled && <FitnessCatalogSettings />}
        </PluginSetting>
      ))}
    </>
  );
}
