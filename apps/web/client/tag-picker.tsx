import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { tagKey, taskTag } from "@2do/api/plan";
import { SuggestedInput } from "./suggested-input.tsx";
import { Button } from "./ui/button.tsx";
import { tagChoices } from "./tag-query.ts";
import "./task-organization.css";

type Props = {
  value: string[];
  onChange: (tags: string[]) => void;
  disabled?: boolean;
  inferred?: boolean;
};

export function TagPicker({ value, onChange, inferred, disabled }: Props) {
  const [draft, setDraft] = useState("");
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState("");
  const { data } = useQuery({ ...tagChoices, enabled: opened });
  const keys = new Set(value.map(tagKey));
  const options = (data ?? []).filter((label) => !keys.has(tagKey(label)));
  function add() {
    const parsed = taskTag.safeParse(draft.trim().replace(/^#/, ""));
    if (!parsed.success) return setError("Use a label of up to 40 characters without #.");
    if (keys.has(tagKey(parsed.data))) return setError("This tag is already here.");
    onChange([
      ...value,
      options.find((label) => tagKey(label) === tagKey(parsed.data)) ?? parsed.data,
    ]);
    setError("");
    setDraft("");
  }
  return (
    <div className="tag-picker">
      {value.length > 0 && (
        <div className="task-tag-list">
          {value.map((label) => (
            <Button
              key={label}
              size="xs"
              disabled={disabled}
              aria-label={"Remove tag " + label}
              onClick={() => {
                setError("");
                onChange(value.filter((item) => item !== label));
              }}
            >
              {label} <X aria-hidden="true" />
            </Button>
          ))}
          {inferred && <small>Auto-tagged</small>}
        </div>
      )}
      {value.length < 12 && (
        <div className="task-tag-entry">
          <SuggestedInput
            custom
            options={options}
            value={draft}
            aria-label="New tag"
            placeholder="Add a tag, e.g. School"
            maxLength={41}
            disabled={disabled}
            onFocus={() => setOpened(true)}
            onChange={(e) => {
              setDraft(e.target.value);
              setError("");
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.stopPropagation();
              if (draft.trim()) add();
            }}
          />
          <Button
            size="icon"
            aria-label="Add tag"
            disabled={!draft.trim() || disabled}
            onClick={add}
          >
            <Plus aria-hidden="true" />
          </Button>
        </div>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
