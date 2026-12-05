import { useId, type ComponentProps } from "react";

type Props = ComponentProps<"input"> & { options: readonly string[]; custom?: boolean };

function escapePattern(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// The native suggestion list supports keyboard, touch and an enclosing form's label/validation.
export function SuggestedInput({ options, custom, onChange, ...props }: Props) {
  const id = useId();
  return (
    <>
      <input
        {...props}
        type="text"
        list={id}
        autoComplete="off"
        pattern={custom ? undefined : options.map(escapePattern).join("|")}
        title={custom ? undefined : "Choose a suggested value"}
        placeholder={props.placeholder ?? (custom ? "Choose or add a value…" : "Type to search…")}
        onChange={(event) => {
          const input = event.currentTarget;
          const match = options.find(
            (option) => option.toLowerCase() === input.value.trim().toLowerCase(),
          );
          if (match) input.value = match;
          onChange?.(event);
        }}
      />
      <datalist id={id}>
        {options.map((option) => (
          <option key={option} value={option} />
        ))}
      </datalist>
    </>
  );
}
