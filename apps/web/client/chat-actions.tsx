import { useState } from "react";
import { ChevronRight, Layers2 } from "lucide-react";
import { contextMatches } from "@2do/api/agents-workspace";
import type { FlueConversationPart } from "@flue/sdk";
import { agentsHref, chatLocation, openAgents } from "./agents-navigation.ts";

type ToolCall = Extract<FlueConversationPart, { type: "dynamic-tool" }>;

function retrievedSources(raw: unknown) {
  try {
    if (typeof raw === "string") raw = JSON.parse(raw);
    if (raw && typeof raw === "object" && "content" in raw && Array.isArray(raw.content))
      raw = JSON.parse(raw.content[0]?.text ?? "null");
    return contextMatches.safeParse(raw).data;
  } catch {
    return undefined;
  }
}
export function RetrievedSources({ output }: { output: unknown }) {
  const sources = retrievedSources(output);
  if (!sources) return <span>Search completed</span>;
  if (!sources.length) return <span>No matches</span>;
  return (
    <div className="context-results">
      {sources.map((m) => {
        const to = chatLocation(m.chat, { message: m.messageId, generation: m.generation });
        return (
          <a
            key={m.chat + m.messageId}
            href={agentsHref(to)}
            onClick={(e) => {
              if (!e.ctrlKey && !e.metaKey) {
                e.preventDefault();
                openAgents(to);
              }
            }}
          >
            {m.title} · {m.excerpt} ↗
          </a>
        );
      })}
    </div>
  );
}

const actionLabels: Record<string, string> = {
  searchTasks: "Searched tasks",
  listTasks: "Checked tasks",
  getTask: "Checked task details",
  readPage: "Read a notebook page",
  listAgentInbox: "Checked the inbox",
  searchConversationContext: "Searched conversations",
  proposeChanges: "Submitted planner changes",
  proposeTime: "Proposed a time change",
  askUser: "Asked a question",
  showWorkspace: "Requested a workspace action",
};

export function ActionName({ toolName }: { toolName: string }) {
  const name = toolName.split("__").at(-1) ?? toolName;
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ")
    .replace(/^./, first => first.toUpperCase());
}

function displayValue(value: unknown): string {
  if (typeof value === "string") {
    try { return JSON.stringify(JSON.parse(value), null, 2); }
    catch { return value; }
  }
  return JSON.stringify(value, null, 2) ?? "";
}

function ToolResult({ part }: { part: ToolCall }) {
  const [open, setOpen] = useState(false);
  if (part.state === "output-error") return <p className="quick-call-error">{part.errorText}</p>;
  if (part.state !== "output-available") return null;
  return (
    <details className="quick-result" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Result</summary>
      {open && (part.toolName.endsWith("searchConversationContext")
        ? <RetrievedSources output={part.output} />
        : <pre>{displayValue(part.output)}</pre>)}
    </details>
  );
}

export function QuickChatActions({ calls }: { calls: ToolCall[] }) {
  const [open, setOpen] = useState(false);
  const failed = calls.filter(call => call.state === "output-error").length;
  const running = calls.some(call => call.state === "input-available");
  const single = calls.length === 1 && calls[0].state === "output-available" && calls[0];
  const summary = (single && actionLabels[single.toolName.split("__").at(-1)!]) ||
    `${calls.length} ${calls.length === 1 ? "action" : "actions"}`;
  return (
    <details className="quick-actions operation-group" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        <Layers2 size={13} aria-hidden="true" /><span>{summary}</span>
        {failed > 0 && <span className="quick-call-error">· {failed} failed</span>}
        {running && <span>· Running</span>}
        <ChevronRight className="quick-disclosure-chevron" size={12} aria-hidden="true" />
      </summary>
      {open && <ol>{calls.map(call => (
        <li key={call.toolCallId}>
          <div className="quick-call-heading">
            <span><ActionName toolName={call.toolName} /></span>
            <small>{call.state === "output-error" ? "Failed" : call.state === "input-available" ? "Running" : "Completed"}</small>
          </div>
          {call.input != null && <details className="quick-result"><summary>Inputs</summary>
            <pre>{displayValue(call.input)}</pre>
          </details>}
          <ToolResult part={call} />
        </li>
      ))}</ol>}
    </details>
  );
}
