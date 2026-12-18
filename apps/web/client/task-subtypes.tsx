import { Button } from "./ui/button.tsx";
import { SuggestedInput } from "./suggested-input.tsx";
import { capturePollInterval, captureResumeLabel } from "./task-polling.ts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, queryClient } from "./query.ts";
import { useId, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
import type { Task } from "@2do/api/plan";
import type {
  TaskDetails,
  EligibleTaskPrompt,
  TaskPluginInstallation,
  TaskSubtype,
  WriteTaskSubtype,
} from "@2do/api/task-plugins";
import { Modal } from "./modal.tsx";
import { WorkflowActions } from "./workflow-actions.tsx";
import { ChevronRight, Plus, RefreshCw } from "lucide-react";
import { TaskTypeIcon } from "./task-type-icon.tsx";
import { readTaskDetails, saveTaskSubtype, useTaskPlugins } from "./task-plugin-api.ts";
import { supportsKind } from "@2do/api/task-plugins";
import { fieldName, readFields, writeFields, type FieldValues } from "./subtype-fields.ts";
import { useFitnessCatalog } from "./fitness-catalog-api.ts";

export type Subtype = TaskPluginInstallation["subtypes"][number];
type Write = (input: WriteTaskSubtype) => Promise<void>;

export function useTaskDetails(task: Task, active: boolean) {
  const queryKey = ["planner", "details", task.id];
  const query = useQuery({
    queryKey,
    enabled: active,
    queryFn: ({ signal }) => readTaskDetails(task.id, signal),
    refetchInterval: ({state: { data, status }}) => capturePollInterval(
      data, status === "error", data?.workflows?.some(w => w.pending),
    ),
  });
  return {
    details: query.data,
    error: query.error?.message,
    refresh: query.refetch,
    accept: (subtype: TaskSubtype) =>
      queryClient.setQueryData<TaskDetails>(
        queryKey,
        (current) =>
          current && {
            ...current,
            subtypes: [...current.subtypes.filter((s) => s.typeId !== subtype.typeId), subtype],
          },
      ),
  };
}

function ActivityInput(props: ComponentProps<"input">) {
  const id = useId();
  const { data } = useFitnessCatalog();
  return (
    <>
      <input {...props} list={id} />
      <datalist id={id}>
        {data?.activities.map((activity) => <option key={activity.id} value={activity.label} />)}
      </datalist>
    </>
  );
}

function SubtypeEditor({
  editor,
  typeId,
  label,
  values,
  saved,
  disabled,
  busy,
  onChange,
  onSubmit,
  compact = false,
  discard,
}: {
  editor: NonNullable<Subtype["editor"]>;
  typeId: string;
  label: string;
  values: FieldValues;
  saved: boolean;
  disabled: boolean;
  busy: boolean;
  onChange: (name: string, value: string) => void;
  onSubmit: (event: FormEvent) => void;
  compact?: boolean;
  discard?: () => void;
}) {
  return (
    <form className={compact ? "editor property-editor" : "editor"} aria-label={label + " fields"} onSubmit={onSubmit}>
      {editor.map((group) => {
        const inputs = group.fields.map((field) => {
          const name = fieldName(group, field);
          const value = values[name] ?? "";
          const TextInput = typeId === "fitness.activity" && name === "activity" ? ActivityInput : "input";
          return (
            <label key={name} data-field={name}>
              <span>{field.label}</span>
              {field.kind === "text-list" ? (
                <>
                  <textarea
                    rows={compact ? 1 : 2}
                    placeholder={compact ? "Add items…" : undefined}
                    disabled={busy}
                    value={value}
                    onChange={(event) => onChange(name, event.currentTarget.value)}
                  />
                  <small className="field-help">One item per line</small>
                </>
              ) : field.kind === "choice" ? (
                <SuggestedInput disabled={busy} options={field.options} value={value} onChange={e=>onChange(name,e.target.value)} />
              ) : field.kind === "text" && field.suggestions ? (
                <SuggestedInput disabled={busy} options={field.suggestions} custom maxLength={field.maxLength}
                  value={value} placeholder={"Choose or add " + field.label.toLowerCase() + "…"}
                  onChange={e=>onChange(name,e.target.value)} />
              ) : field.kind === "text" ? (
                <TextInput disabled={busy} placeholder={compact ? "Add value…" : undefined} maxLength={field.maxLength} value={value} onChange={e=>onChange(name,e.target.value)} />
              ) : (
                <input
                  disabled={busy}
                  type="number"
                  min={field.min}
                  step="any"
                  value={value}
                  onChange={(event) => onChange(name, event.currentTarget.value)}
                />
              )}
            </label>
          );
        });
        return group.key ? (
          <fieldset className="subtype-fieldset" key={group.key}>
            {group.label && <legend>{group.label}</legend>}
            <div className="field-pair">{inputs}</div>
          </fieldset>
        ) : (
          <div className="editor" key="main">
            {inputs}
          </div>
        );
      })}
      {(!compact || discard) && <div className="actions">
        <button type="submit" disabled={disabled}>
          Save {label}
        </button>
        {discard && <button type="button" className="plain" disabled={busy} onClick={discard}>Cancel</button>}
        {saved && <small role="status">Saved</small>}
      </div>}
    </form>
  );
}

export function SubtypeRemoval({
  label,
  revision,
  busy,
  error,
  cancel,
  remove,
}: {
  label: string;
  revision?: string;
  busy: boolean;
  error: string;
  cancel: () => void;
  remove: (revision: string) => void;
}) {
  if (!revision) return null;
  return (
    <Modal title={"Remove " + label + "?"} close={cancel} alert>
      <p>This removes the saved {label} details from this task.</p>
      <button type="button" className="danger" disabled={busy} onClick={() => remove(revision)}>
        Remove {label}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}

export function SubtypeCard({
  definition,
  subtype,
  write,
  refresh,
  layout = "inspector",
  children,
  recorded = false,
}: {
  definition: Subtype;
  recorded?: boolean;
  subtype: TaskSubtype | undefined;
  write: Write;
  refresh: () => void;
  layout?: "inspector" | "prompt" | "properties";
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState<{ base: TaskSubtype; values: FieldValues }>();
  const [validationError, setValidationError] = useState("");
  const [removeRevision, setRemoveRevision] = useState<string>();
  const { editor = [], label } = definition;
  const data = subtype?.data;
  const values = draft?.values ?? (data ? readFields(editor, data) : {});
  const changed = !!draft && draft.base.revision !== subtype?.revision;
  const editable = !recorded &&
    (draft?.base ?? subtype)?.schemaVersion === definition.schemaVersion && editor.length > 0;

  const mutation = useMutation({
    mutationFn: write,
    onMutate: () => setValidationError(""),
    onSuccess: () => {
      setDraft(undefined);
      setRemoveRevision(undefined);
    },
    onSettled: () => {
      refresh();
    },
  });
  const busy = mutation.isPending;
  const error = validationError || mutation.error?.message || "";

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft?.base.data || changed || busy) return;
    try {
      const updated = writeFields(editor, draft.base.data, draft.values);
      mutation.mutate({ revision: draft.base.revision, data: updated });
    } catch (cause) {
      setValidationError(cause instanceof Error ? cause.message : "Check the subtype fields.");
    }
  }

  if (!data && !draft && layout === "properties") return null;
  if (!data && !draft && layout === "prompt") return <small>This detail is no longer available.</small>;
  if (!data && !draft)
    return (
      <div className="type-add">
        <Button size="xs"
          disabled={busy}
          onClick={() =>
            mutation.mutate({
              revision: subtype?.revision ?? null,
              data: definition.initialData ?? {},
            })
          }
        >
          <Plus aria-hidden="true" />Add {label}
        </Button>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    );

  const storedFields = data ? readFields(editor, data) : {};
  const fieldEditor = (
    <SubtypeEditor
      editor={editor}
      typeId={definition.id}
      compact={layout === "properties"}
      discard={layout === "properties" && draft ? () => {
        setDraft(undefined);
        setValidationError("");
        mutation.reset();
      } : undefined}
      label={label}
      values={values}
      saved={mutation.isSuccess && !draft && !!data}
      disabled={!draft || busy || changed}
      busy={busy}
      onSubmit={submit}
      onChange={(name, value) => {
        if (!subtype) return;
        setDraft((current) => ({
          base: current?.base ?? subtype,
          values: { ...(current?.values ?? values), [name]: value },
        }));
      }}
    />
  );

  return (
    <section className={layout === "properties" ? "inline-properties" : "subtype-card"} data-subtype={definition.id} aria-label={label}>
      {layout === "inspector" && (
        <div className="section-head">
          <h4>
            <TaskTypeIcon icon={definition.icon} />
            {label}
          </h4>
          <button
            type="button"
            className="plain"
            disabled={busy || changed}
            aria-label={"Remove " + label}
            onClick={() => setRemoveRevision(subtype?.revision)}
          >
            Remove
          </button>
        </div>
      )}
      {layout === "inspector" && subtype && (
        <small className="type-source">
          {recorded ? "Recorded by Fitbit" : subtype.source === "automatic" ? "Detected automatically" : "User-confirmed"}
        </small>
      )}
      {layout === "inspector" && editable && data && (
        <dl className="type-values">
          {editor.flatMap((g) =>
            g.fields.flatMap((f) => {
              const value = storedFields[fieldName(g, f)];
              return value
                ? [
                    <div key={fieldName(g, f)}>
                      <dt>{f.label}</dt>
                      <dd>{value.replaceAll("\n", ", ")}</dd>
                    </div>,
                  ]
                : [];
            }),
          )}
        </dl>
      )}
      {!recorded && !editable && subtype && subtype.schemaVersion !== definition.schemaVersion && (
        <small>These details were saved with a different version of the plugin and are read-only.</small>
      )}
      {editable &&
        (layout !== "inspector" ? (
          fieldEditor
        ) : (
          <details className="type-edit">
            <summary><ChevronRight size={14} />Edit {label} details</summary>
            {fieldEditor}
          </details>
        ))}
      {children}
      {changed && (
        <div className="actions">
          <p className="error" role="alert">
            {label} changed while you were editing.
          </p>
          <button
            type="button"
            onClick={() => {
              setDraft(undefined);
              setValidationError("");
              mutation.reset();
            }}
          >
            Use latest details
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <SubtypeRemoval
        label={label}
        revision={removeRevision}
        busy={busy}
        error={error}
        cancel={() => setRemoveRevision(undefined)}
        remove={(revision) => mutation.mutate({ revision, data: null })}
      />
    </section>
  );
}

export function PromptFields({ task, prompt }: { task: Task; prompt: EligibleTaskPrompt }) {
  const plugins = useTaskPlugins();
  const { details, error, refresh, accept } = useTaskDetails(task, true);
  const definition = plugins.plugins
    ?.filter((p) => p.enabled)
    .flatMap((p) => p.subtypes)
    .find((t) => t.id === prompt.typeId);
  if (error || plugins.error) return <small role="alert">{error || plugins.error}</small>;
  if (!details || !plugins.plugins) return <small role="status">Loading detail…</small>;
  if (!definition) return <small>This detail is no longer available.</small>;
  const editor = (definition.editor ?? []).flatMap((group) => {
    const fields = group.fields.filter((f) => fieldName(group, f) === prompt.field);
    return fields.length
      ? [{ ...group, fields: group.requiredTogether ? group.fields : fields }]
      : [];
  });
  return (
    <SubtypeCard
      layout="prompt"
      definition={{ ...definition, editor }}
      subtype={details.subtypes.find((s) => s.typeId === definition.id)}
      refresh={refresh}
      write={async (input) => {
        accept(await saveTaskSubtype(task.id, definition.id, input));
      }}
    />
  );
}

export function TaskSubtypes({
  task,
  active,
  openPlugins,
  renderPrompts,
}: {
  task: Task;
  active: boolean;
  openPlugins: () => void;
  renderPrompts?: (typeId: string) => ReactNode;
}) {
  const { plugins, error: pluginError, retry } = useTaskPlugins();
  const { details, error, refresh, accept } = useTaskDetails(task, active);
  const definitions = plugins?.filter(({ enabled }) => enabled).flatMap(({ subtypes }) => subtypes).filter(type => supportsKind(type.appliesTo, task.kind));
  const classify = useMutation({
    mutationFn: () => api.POST("/api/tasks/{id}/classify", { params: { path: { id: task.id } } }),
    onSuccess: () =>
      Promise.all([
        refresh(),
        queryClient.invalidateQueries({ queryKey: ["planner", "summaries"] }),
      ]),
  });
  const canClassify = details && (definitions?.length ?? 0) > 0;
  const receipt = details?.lastClassification;
  const attached = new Set(details?.subtypes.filter(s => s.data).map(s => s.typeId));
  const ordered = definitions?.toSorted((a, b) => Number(attached.has(a.id)) - Number(attached.has(b.id)));
  const matchedLabels = receipt?.matched.map(
    (id) => definitions?.find((d) => d.id === id)?.label ?? id,
  );
  const card = (definition: Subtype) => (
    <SubtypeCard
      key={task.id + definition.id}
      recorded={definition.id === "fitness.activity" && details?.wearable?.origin === "created"}
      definition={definition}
      subtype={details?.subtypes.find(({ typeId }) => typeId === definition.id)}
      refresh={refresh}
      write={async (input) => {
        accept(await saveTaskSubtype(task.id, definition.id, input));
      }}
    >
      {renderPrompts?.(definition.id)}
      {details?.workflows
        ?.filter((workflow) => workflow.typeId === definition.id)
        .map((workflow) => (
          <WorkflowActions key={workflow.typeId} taskId={task.id} workflow={workflow} />
        ))}
    </SubtypeCard>
  );
  return (
    <section className="task-subtypes" aria-label="Task subtypes">
      {!definitions?.length && plugins && (
        <Button size="xs" onClick={openPlugins}>Enable plugins</Button>
      )}
      {(pluginError || error) && (
        <div className="actions">
          <p className="error" role="alert">
            {pluginError || error}
          </p>
          <button
            type="button"
            onClick={() => {
              if (pluginError) retry();
              if (error) refresh();
            }}
          >
            Retry
          </button>
        </div>
      )}
      {(!plugins || !details) && !pluginError && !error && <p role="status">Loading types…</p>}
      {details?.classification === "pending" && (
        <p className="type-note" role="status">
          {details.classificationResumeAt ? "Saved. " + captureResumeLabel(details.classificationResumeAt) +
            " because the daily limit was reached. You can edit this task now." : "Checking task types…"}
        </p>
      )}
      {details?.extracting && <p className="type-note" role="status">Reading fields from the title…</p>}
      {details?.classification === "failed" && (
        <p className="type-note" role="status">
          Couldn’t check task types.
        </p>
      )}
      {details && definitions?.length === 0 && (
        <p className="type-note">No task types available for this item.</p>
      )}
      {details && !task.due && definitions?.some(d=>d.captureTiming==="deadline" && details.subtypes.some(s=>s.typeId===d.id && s.data)) && <p className="type-note">Set the cutoff under Edit event → Due by.</p>}
      {details?.wearable && !details.workflows?.some(w => w.typeId === "fitness.activity" && w.status === "Recorded") && <p className="type-note"><strong>Recorded by Fitbit</strong> · {details.wearable.activity} · {Number(details.wearable.minutes.toFixed(1))} active min
        {details.wearable.km!==null && " · "+Number(details.wearable.km.toFixed(2))+" km"} · {new Date(details.wearable.start).toLocaleString()}</p>}
      {details && ordered?.map(card)}
      {receipt && (
        <div className="type-activity">
          <h3>Activity</h3>
          <p>
            <span>
              {matchedLabels?.length ? "Matched " + matchedLabels.join(", ") : "No matching types"}
            </span>
          </p>
          <time dateTime={receipt.checkedAt}>
            {new Date(receipt.checkedAt).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })}
          </time>
        </div>
      )}
      {canClassify && details.classification !== "pending" && (
        <div className="type-refresh">
          <Button variant="ghost" size="xs" disabled={classify.isPending} onClick={() => classify.mutate()}>
            <RefreshCw size={12} aria-hidden="true" />
            {classify.isPending
              ? "Checking…"
              : details.classification === "failed"
                ? "Retry classification"
                : receipt || details.subtypes.some((s) => s.source === "automatic")
                  ? "Recheck types"
                  : "Classify task"}
          </Button>
        </div>
      )}
      {classify.isError && (
        <p className="error" role="alert">
          {classify.error.message}
        </p>
      )}
    </section>
  );
}
