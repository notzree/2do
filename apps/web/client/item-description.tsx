import { useState, type FormEvent } from "react";
import { maxDescriptionLength, type Task } from "@2do/api/plan";
import type { Mutate } from "./use-plan.ts";

export function ItemDescription({ task, update, busy }: {
  task: Task;
  update: Mutate["updateTask"];
  busy: boolean;
}) {
  const current = task.description ?? "";
  const [draft, setDraft] = useState<{ original: string; text: string }>();
  const [failed, setFailed] = useState(false);
  const conflict = draft && current !== draft.original && current !== draft.text;

  function reset() {
    setDraft(undefined);
    setFailed(false);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || conflict || busy) return;
    const description = draft.text.trim() ? draft.text : null;
    if ((description ?? "") === current || await update(task.id, { revision: task.revision, description })) reset();
    else setFailed(true);
  }
  return (
    <form className="item-description" onSubmit={save}>
      <label>
        Description
        <textarea
          rows={2}
          maxLength={maxDescriptionLength}
          value={draft?.text ?? current}
          placeholder="Add details…"
          readOnly={busy}
          onKeyDown={event => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
          onChange={event => {
            const text = event.target.value;
            setDraft(text === current ? undefined : { original: draft?.original ?? current, text });
            setFailed(false);
          }}
        />
      </label>
      {draft && (
        <div className="actions">
          <button type="submit" title="Save description (⌘ or Ctrl + Enter)" disabled={busy || !!conflict}>Save description</button>
          <button type="button" className="plain" disabled={busy} onClick={reset}>
            {conflict ? "Load latest" : "Cancel"}
          </button>
        </div>
      )}
      {conflict ? <small role="alert">The description changed elsewhere. Copy your draft before loading the latest version.</small>
        : failed && <small role="alert">Couldn’t save the description. Your draft is still here.</small>}
    </form>
  );
}
