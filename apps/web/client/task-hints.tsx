import { InspectButton } from "./task-menu.tsx";
import { createContext, useContext, useId, useRef, useState, type ReactNode } from "react";
import { Ban, ChevronRight, EyeOff } from "lucide-react";
import {ReminderPicker} from "./item-reminder.tsx";
import {describeReminder} from "./reminder-display.ts";
import { InspectorSection } from "./inspector-section.tsx";
import { useMutation } from "@tanstack/react-query";
import { captureResumeLabel } from "./task-polling.ts";
import type { Task } from "@2do/api/plan";
import type { TaskSummary } from "@2do/api/task-summaries";
import { summariesKey, type usePlannerTaskHints } from "./task-summary-api.ts";
import { api, queryClient } from "./query.ts";
import { PromptFields } from "./task-subtypes.tsx";
import { InlineTaskProperties } from "./inline-task-properties.tsx";
import { ItemDescription } from "./item-description.tsx";
import type { Mutate } from "./use-plan.ts";
import { TaskTypeIcon } from "./task-type-icon.tsx";
import "./task-hints.css";
import { CommentMarkerButton } from "./notebook-comments.tsx";
import { startTaskComment } from "./chats.ts";

const Summaries = createContext<ReadonlyMap<string, TaskSummary>>(new Map());

export function WeekTaskHints({
  hints,
  children,
  showErrors = true,
}: {
  hints: Pick<ReturnType<typeof usePlannerTaskHints>, "summaries" | "failed">;
  children: ReactNode;
  showErrors?: boolean;
}) {
  const { summaries, failed } = hints;
  return (
    <Summaries.Provider value={summaries}>
      {children}
      {showErrors && failed.length > 0 && (
        <div className="hint-status" role="status">
          Task hints unavailable.{" "}
          <button
            type="button"
            onClick={() => {
              for (const q of failed) void q.refetch();
            }}
          >
            Retry
          </button>
        </div>
      )}
    </Summaries.Provider>
  );
}

function PromptPreference({
  taskId,
  prompt,
  skipped,
}: {
  taskId: string;
  prompt: TaskSummary["prompts"][number];
  skipped: boolean;
}) {
  const mutation = useMutation({
    mutationFn: () =>
      api.PUT("/api/tasks/{id}/prompts/{promptId}", {
        params: { path: { id: taskId, promptId: prompt.id } },
        body: { skipped },
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: summariesKey }),
  });
  return (
    <>
      <button
        type="button"
        className="plain"
        disabled={mutation.isPending}
        onClick={() => mutation.mutate()}
        aria-label={(skipped ? "Skip " : "Restore ") + prompt.label}
      >
        {skipped ? "Skip" : "Restore"}
      </button>
      {mutation.isError && <small role="alert">{mutation.error.message}</small>}
    </>
  );
}

export function InspectorPrompt({
  task,
  prompt,
}: {
  task: Task;
  prompt: TaskSummary["prompts"][number];
}) {
  const [editing, setEditing] = useState(false);
  return (
    <div>
      <div className="hint-actions">
        <span>{prompt.label}</span>
        <button
          type="button"
          aria-expanded={editing}
          aria-label={(editing ? "Close detail: " : "Add detail: ") + prompt.label}
          onClick={() => prompt.workflowAction ? startTaskComment(task.id,task.title) : setEditing(!editing)}
        >
          {prompt.workflowAction ? "Reply" : editing ? "Close" : "Add detail"}
        </button>
        {!editing && <PromptPreference taskId={task.id} prompt={prompt} skipped />}
      </div>
      {editing && <PromptFields task={task} prompt={prompt} />}
    </div>
  );
}

export function SkippedHints({
  taskId,
  prompts,
}: {
  taskId: string;
  prompts: TaskSummary["prompts"];
}) {
  const skipped = prompts.filter((p) => p.skipped);
  if (!skipped.length) return null;
  return (
    <InspectorSection title="Skipped hints" icon={EyeOff} count={skipped.length}>
      {skipped.map((prompt) => (
        <div className="hint-actions" key={prompt.id}>
          {prompt.label}
          <PromptPreference taskId={taskId} prompt={prompt} skipped={false} />
        </div>
      ))}
    </InspectorSection>
  );
}

function describeTask(task: Task, inlays: TaskSummary["inlays"], promptCount: number, meta?: string) {
  return (
    [
      ...inlays.map((inlay) =>
        inlays.length > 1 || Number.isFinite(Number(inlay.value))
          ? inlay.label + " · " + inlay.value
          : inlay.value,
      ),
      meta,task.meeting?.location,task.reminder && describeReminder(task.reminder),
      task.carriedFrom?.length &&
        (task.createdDate ? "Created " + task.createdDate : "Carried from " + task.carriedFrom[0]) +
          " · carried " +
          task.carriedFrom.length +
          "×",
      promptCount > 0 &&
        (promptCount === 1 ? "1 optional detail" : promptCount + " optional details"),
    ]
      .filter(Boolean)
      .join(" · ") || "Details"
  );
}

function TaskTags({ task, subtasks, inspect, summary, prompt }: {
  task: Task;
  subtasks: Task[];
  inspect: () => void;
  summary?: TaskSummary;
  prompt?: string;
}) {
  const types = summary?.types ?? [];
  return (
    <div className="hint-tags">
      {task.tags?.slice(0, 2).map(label =>
        <button key={label} type="button" className="hint-chip" onClick={inspect}
          title={(task.inferredTags ? "Auto-tagged " : "Tag ") + label}>#{label}</button>)}
      {(task.tags?.length ?? 0) > 2 && <button type="button" className="hint-chip" onClick={inspect}>
        +{task.tags!.length - 2} tags
      </button>}
      {task.status === "cancelled" && <span className="hint-chip"><Ban size={13} />Cancelled</span>}
      {task.status === "planned" && <ReminderPicker task={task}/>}
      {(task.recurrence||task.seriesId) && <button type="button" className="hint-chip" onClick={inspect}>{task.recurrence?"Repeats "+task.recurrence.frequency:"Repeats"}</button>}
      <CommentMarkerButton task target={task.id} label={task.title} prompt={prompt}/>
      {subtasks.length > 0 && <span className="hint-chip">
        {subtasks.filter(child => child.completed).length}/{subtasks.length} {subtasks.length === 1 ? "subtask" : "subtasks"}
      </span>}
      {task.kind !== "task" && (
        <button type="button" className="hint-chip" onClick={inspect} title="Task kind">
          <TaskTypeIcon icon="calendar" />
          Event
        </button>
      )}
      {types.map((t) => (
        <button
          type="button"
          key={t.typeId}
          className="hint-chip"
          onClick={inspect}
          aria-label={[`Inspect ${t.label}`, t.status, t.status === "Recorded" ? "Fitbit" : t.source === "automatic" ? "Inferred" : "User-selected"].filter(Boolean).join(" · ")}
          title={t.status === "Recorded" ? "Recorded by Fitbit" : t.source === "automatic" ? "Inferred type" : "User-selected type"}
        >
          <TaskTypeIcon icon={t.icon} />
          {t.label}
          {t.status && <span className="hint-chip-status">{t.status}</span>}
        </button>
      ))}
      {summary?.classificationResumeAt && <span className="hint-chip" title={captureResumeLabel(summary.classificationResumeAt)}>AI queued</span>}
      {summary?.classification === "pending" && !summary.classificationResumeAt && (
        <span className="hint-pending" role="status" title="Checking task types">
          <span aria-hidden="true" />
          Classifying
        </span>
      )}
    </div>
  );
}

export function TaskHints({
  task,
  update,
  busy,
  inspect,
  title,
  meta,
  subtasks = [],
  checklist,
  outline,
}: {
  task: Task;
  update: Mutate["updateTask"];
  busy: boolean;
  inspect: () => void;
  title: ReactNode;
  meta?: string;
  subtasks?: Task[];
  checklist?: ReactNode;
  outline?: ReactNode;
}) {
  const summary = useContext(Summaries).get(task.id);
  const [panel, setPanel] = useState<"initial" | "open" | "closed">("initial");
  const expanded = panel === "open";
  const body = useRef<HTMLDivElement>(null);
  const bodyId = useId();
  const prompts = summary?.prompts.filter((p) => !p.skipped) ?? [];
  const context = describeTask(task, summary?.inlays ?? [], prompts.length, meta);
  return (
    <div className="task-hints" data-expanded={expanded || undefined}>
      <div className="hint-heading">
        {title}
        <TaskTags task={task} subtasks={subtasks} inspect={inspect} summary={summary}
          prompt={task.completed ? prompts[0]?.label : undefined} />
        <InspectButton task={task} inspect={inspect} />
      </div>
      <div className="hint-context">
        <button
          type="button"
          className="hint-toggle"
          data-task-enrich
          aria-expanded={expanded}
          aria-controls={panel !== "initial" ? bodyId : undefined}
          aria-label={`${expanded ? "Collapse" : "Expand"} details for ${task.title}. ${context}`}
          onKeyDown={(event) => {
            if (!expanded || event.key !== "l" || event.altKey || event.ctrlKey || event.metaKey)
              return;
            const log = body.current?.querySelector<HTMLButtonElement>("[data-log-shortcut]");
            if (log) {
              event.preventDefault();
              event.stopPropagation();
              log.click();
            }
          }}
          onClick={() => setPanel(expanded ? "closed" : "open")}
        >
          <ChevronRight size={13} aria-hidden="true" />
          <span>{context}</span>
        </button>
        {summary?.classification === "failed" && (
          <button type="button" className="hint-failed" onClick={inspect}>
            Classification failed
          </button>
        )}
      </div>
      {(panel !== "initial" || outline) && (
        <div className={expanded ? "hint-body" : undefined} id={bodyId} ref={body} hidden={!expanded && !outline}>
          {panel !== "initial" && <div hidden={!expanded}>{checklist}</div>}
          {outline}
          {panel !== "initial" && <div hidden={!expanded}>
          <ItemDescription key={task.id} task={task} update={update} busy={busy} />
          <InlineTaskProperties
            task={task}
            active={expanded}
            inspect={inspect}
            renderPrompts={(typeId) =>
              prompts
                .filter((prompt) => prompt.typeId === typeId)
                .map((prompt) => (
                  <div className="hint-actions" key={prompt.id}>
                    <span>{prompt.label}</span>
                    <button
                      type="button"
                      aria-label={"Add detail: " + prompt.label}
                      onClick={() => {
                        if (prompt.workflowAction) { startTaskComment(task.id,task.title); return; }
                        const label = body.current?.querySelector<HTMLLabelElement>(
                          `[data-subtype="${CSS.escape(typeId)}"] [data-field="${CSS.escape(prompt.field)}"]`,
                        );
                        label?.control?.focus();
                      }}
                    >
                      {prompt.workflowAction ? "Reply" : "Add detail"}
                    </button>
                    <PromptPreference taskId={task.id} prompt={prompt} skipped />
                  </div>
                ))
            }
          />
          </div>}
        </div>
      )}
    </div>
  );
}
