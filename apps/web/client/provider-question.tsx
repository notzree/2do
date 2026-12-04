import type { InboxDecision, InboxItem } from "@2do/api/agent-inbox";
import type { FormEvent } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { ChevronDown, X } from "lucide-react";
import Markdown from "react-markdown";

type Request = NonNullable<InboxItem["elicitation"]>;
type Field = Extract<Request, { mode: "form" }>["fields"][number];
type Answer = NonNullable<InboxDecision["elicitation"]>;

export function providerUrl(url: string, host: string) {
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol === "https:" &&
      parsed.host === host &&
      !parsed.username &&
      !parsed.password
    )
      return parsed.href;
  } catch {
    /* Unknown providers can supply malformed destinations. */
  }
}

export function providerFormValues(fields: Field[], form: FormData) {
  const entries: [string, string | number | boolean][] = [];
  for (const field of fields) {
    const value = form.get(field.name);
    if (typeof value !== "string" || value === "") continue;
    entries.push([
      field.name,
      field.type === "boolean"
        ? value === "true"
        : field.type === "integer" || field.type === "number"
          ? Number(value)
          : value,
    ]);
  }
  return Object.fromEntries(entries);
}
function FormField({ field }: { field: Field }) {
  const props = { name: field.name, required: field.required, "aria-label": field.label };
  const options = field.options;
  if (field.type === "boolean" || options?.length) {
    const choices = field.type === "boolean"
      ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }]
      : (options ?? []).map((value, i) => ({ value, label: field.optionLabels?.[i] ?? value }));
    if (!field.required) choices.unshift({ value: "", label: "Unspecified" });
    return (
      <fieldset className="provider-choices">
        <legend>{field.label}</legend>
        <div className="provider-choice-list">
          {choices.map(({ value, label }) => (
            <label className="provider-choice" key={value}>
              <input type="radio" name={field.name} value={value} required={field.required}
                defaultChecked={!field.required && value === ""} />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  if (field.type === "number" || field.type === "integer")
    return (
      <label>
        {field.label}
        <input
          {...props}
          type="number"
          step={field.type === "integer" ? "1" : "any"}
          min={field.min}
          max={field.max}
        />
      </label>
    );
  return (
    <label>
      {field.label}
      <input
        {...props}
        type="text"
        minLength={field.minLength}
        maxLength={Math.min(field.maxLength ?? 2000, 2000)}
      />
    </label>
  );
}

function ProviderMessage({ message }: { message: string }) {
  return <div className="provider-message">
    <Markdown allowedElements={["p", "strong", "em", "ul", "ol", "li", "blockquote", "br", "code", "pre"]} unwrapDisallowed>
      {message}
    </Markdown>
  </div>;
}

function ApprovalChoices({ field, busy, respond }: {
  field: Field; busy: boolean; respond: (answer: Answer) => void;
}) {
  const choices = (field.options ?? []).map((value, index) => ({
    value, label: field.optionLabels?.[index] ?? value,
  }));
  const secondaryAllow = (choice: { value: string }) =>
    choice.value.startsWith("ALLOW_") && choice.value !== "ALLOW_ONCE";
  const more = choices.filter(secondaryAllow);
  const split = more.length > 0 && choices.some(choice => choice.value === "ALLOW_ONCE");
  const choose = (value: string) => respond({ action: "accept", values: { [field.name]: value } });
  return <fieldset className="provider-choices" disabled={busy}>
    <legend>{field.label}</legend>
    <div className="actions provider-actions">
      {choices.filter(choice => !split || !secondaryAllow(choice)).map(({ value, label }) =>
        <span className="provider-choice-buttons" key={value}>
          <button type="button" className={value === "ALLOW_ONCE" ? "primary" : undefined}
            onClick={() => choose(value)}>{label}</button>
          {value === "ALLOW_ONCE" && split &&
            <Menu.Root modal={false}>
              <Menu.Trigger type="button" disabled={busy} aria-label="More approval options">
                <ChevronDown size={14} aria-hidden="true" />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Content className="receipt-menu" sideOffset={4} collisionPadding={8}>
                  {more.map(option => <Menu.Item key={option.value} disabled={busy}
                    onSelect={() => choose(option.value)}>{option.label}</Menu.Item>)}
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>}
        </span>
      )}
      <button type="button" aria-label="Dismiss approval" title="Dismiss approval"
        onClick={() => respond({ action: "cancel" })}><X size={14} aria-hidden="true" /></button>
    </div>
  </fieldset>;
}

export function ProviderQuestion({
  request,
  busy,
  respond,
}: {
  request: Request;
  busy: boolean;
  respond: (answer: Answer) => void;
}) {
  const field = request.mode === "form" && request.fields.length === 1 ? request.fields[0] : undefined;
  if (field?.name === "approval_choice" && field.type === "string" && field.required && field.options?.length)
    return <div className="inbox-answer provider-question" role="group" aria-label={`Request from ${request.provider}`}>
      <ProviderMessage message={request.message} />
      <ApprovalChoices field={field} busy={busy} respond={respond} />
    </div>;
  const href = request.mode === "url" ? providerUrl(request.url, request.host) : undefined;
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (request.mode === "form")
      respond({
        action: "accept",
        values: providerFormValues(request.fields, new FormData(e.currentTarget)),
      });
    else if (href) respond({ action: "accept" });
  }
  return (
    <form className="inbox-answer provider-question" onSubmit={submit} autoComplete="off">
      <fieldset className="provider-request" disabled={busy} aria-label={`Request from ${request.provider}`}>
        <ProviderMessage message={request.message} />
        {request.mode === "form" ? (
          request.fields.map((field) => <FormField field={field} key={field.name} />)
        ) : href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
            Continue at {request.host}
          </a>
        ) : (
          <p role="alert">This provider link is unavailable.</p>
        )}
        <div className="actions provider-actions">
          <button className="primary" type="submit" disabled={request.mode === "url" && !href}>
            {request.mode === "form" ? "Confirm response" : "I finished"}
          </button>
          {!(request.mode === "form" && request.fields.length === 1 &&
            request.fields[0].options?.includes("DENY_ONCE")) && (
            <button type="button" onClick={() => respond({ action: "decline" })}>Decline</button>
          )}
          <button type="button" onClick={() => respond({ action: "cancel" })}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}
