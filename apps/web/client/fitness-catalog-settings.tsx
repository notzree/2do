import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  createFitnessActivity,
  fitnessKind,
  workoutProvider,
  type WorkoutProvider,
} from "@2do/api/fitness-catalog";
import {
  addFitnessActivity,
  changeFitnessMapping,
  fitnessCatalogKey,
  useFitnessCatalog,
} from "./fitness-catalog-api.ts";

function AddActivity() {
  const client = useQueryClient();
  const add = useMutation({
    mutationFn: addFitnessActivity,
    onSuccess: () => client.invalidateQueries({ queryKey: fitnessCatalogKey }),
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const input = createFitnessActivity.parse({
      label: fields.get("label"),
      kind: fields.get("kind"),
      family: fields.has("running") ? "run" : undefined,
    });
    add.mutate(input, { onSuccess: () => form.reset() });
  }
  return (
    <details>
      <summary>Add a custom activity</summary>
      <form onSubmit={submit}>
        <label>
          Name <input name="label" maxLength={100} required pattern=".*\S.*" />
        </label>
        <label>
          Category
          <select name="kind" defaultValue="sport">
            {fitnessKind.options.map((kind) => (
              <option key={kind}>{kind}</option>
            ))}
          </select>
        </label>
        <label className="fitness-checkbox">
          <input type="checkbox" name="running" /> Count toward running goals
        </label>
        <div>
          <button type="submit" disabled={add.isPending}>Add activity</button>
        </div>
        {add.isError && (
          <p className="error" role="alert">
            {add.error.message}
          </p>
        )}
        {add.isSuccess && <small role="status">Activity added.</small>}
      </form>
    </details>
  );
}

const names: Record<WorkoutProvider, string> = {
  "google-health": "Google Health (Fitbit)",
  "apple-health": "Apple Health",
};
const typed = ":new";

export function FitnessCatalogSettings() {
  const client = useQueryClient();
  const query = useFitnessCatalog();
  const [provider, setProvider] = useState<WorkoutProvider>("google-health");
  const [selected, setSelected] = useState("");
  const save = useMutation({
    mutationFn: changeFitnessMapping,
    onSuccess: () => client.invalidateQueries({ queryKey: ["planner"] }),
  });
  if (query.isError)
    return (
      <p className="error" role="alert">
        {query.error.message}
      </p>
    );
  if (!query.data) return <p role="status">Loading activity catalog…</p>;
  const { activities, types } = query.data;
  const providerTypes = types.filter((row) => row.provider === provider);
  const current = providerTypes.find((row) => row.sourceType === selected);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const sourceType = selected === typed ? String(fields.get("sourceType")).trim() : selected;
    const activityId = String(fields.get("activityId"));
    save.mutate(
      { provider, sourceType, activityId },
      {
        onSuccess() {
          if (selected === typed) setSelected("");
        },
      },
    );
  }

  return (
    <section className="plugin-subtype fitness-catalog">
      <h3>Activity catalog</h3>
      <AddActivity />
      <form onSubmit={submit}>
        <h4>Tracker mappings</h4>
        <label>
          Tracker
          <select
            value={provider}
            disabled={save.isPending}
            onChange={(event) => {
              setProvider(workoutProvider.parse(event.currentTarget.value));
              setSelected("");
              save.reset();
            }}
          >
            {workoutProvider.options.map((id) => (
              <option key={id} value={id}>
                {names[id]}
              </option>
            ))}
          </select>
        </label>
        {provider === "apple-health" && (
          <p>You can save activity mappings now. Apple Health import is unavailable.</p>
        )}
        <label>
          Tracker activity
          <select
            value={selected}
            disabled={save.isPending}
            required
            onChange={(event) => {
              setSelected(event.currentTarget.value);
              save.reset();
            }}
          >
            <option value="">Choose a tracker activity</option>
            {providerTypes
              .filter((row) => !row.activityId)
              .map((row) => (
                <option key={row.sourceType} value={row.sourceType}>
                  {row.sourceType} (unmapped)
                </option>
              ))}
            {providerTypes
              .filter((row) => row.activityId)
              .map((row) => (
                <option key={row.sourceType} value={row.sourceType}>
                  {row.sourceType}
                  {row.overridden ? " (custom mapping)" : ""}
                </option>
              ))}
            <option value={typed}>Enter another tracker type</option>
          </select>
        </label>
        {selected === typed && (
          <label>
            Tracker type code
            <input
              name="sourceType"
              maxLength={120}
              pattern="[A-Za-z0-9_ \-]+"
              disabled={save.isPending}
              required
            />
          </label>
        )}
        {selected && (
          <>
            <label>
              2do activity
              <select
                key={provider + selected + (current?.activityId ?? "")}
                name="activityId"
                defaultValue={current?.activityId ?? ""}
                disabled={save.isPending}
                required
              >
                <option value="">Choose an activity</option>
                {activities.map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <div className="fitness-actions">
              <button type="submit" disabled={save.isPending}>Save mapping</button>
              {current?.overridden && (
                <button
                  type="button"
                  disabled={save.isPending}
                  onClick={() => save.mutate({ provider, sourceType: selected, activityId: null })}
                >
                  Reset to default
                </button>
              )}
            </div>
          </>
        )}
        {save.isError && (
          <p className="error" role="alert">
            {save.error.message}
          </p>
        )}
        {save.isSuccess && <small role="status">Mapping saved.</small>}
      </form>
    </section>
  );
}
