import {ItemPlanning} from "./planning-items.tsx";
import { ItemDescription } from "./item-description.tsx";
import { PlannerDatePicker } from "./planner-date-picker.tsx";
import { EventCalendarLink } from "./connections.tsx";
import { useInspectorPrompts } from "./task-summary-api.ts";
import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, FileText, GitBranch, Mail, PanelRight, PencilLine, Shapes, X } from "lucide-react";
import { taskCapture } from "@2do/api/notebook";
import { kind, type Task, type Plan } from "@2do/api/plan";
import { dayKey, scheduleStart, timeRange } from "./calendar.ts";
import { DependencyGraph } from "./graph.tsx";
import type { Mutate } from "./use-plan.ts";
import { api } from "./query.ts";
import { InspectorPrompt, SkippedHints } from "./task-hints.tsx";
import { ProposeTime } from "./review-inbox.tsx";
import { TaskGoalLinks } from "./planner-goals.tsx";
import { TaskSubtypes, useTaskDetails } from "./task-subtypes.tsx";
import { gmailSourceLink } from "./agent-inbox-api.ts";
import { shiftDate, taskForm, prepareTaskEdit, type TaskForm } from "./task-edits.ts";
import { InspectorSection } from "./inspector-section.tsx";
import "./task-inspector.css";

function TaskEditor({
  task,
  plan,
  day,
  mutate,
  busy,
}: {
  task: Task;
  plan: Plan;
  day: string;
  mutate: Mutate;
  busy: boolean;
}) {
  const [draft, setDraft] = useState<{ base: Task; form: TaskForm }>();
  const [saved, setSaved] = useState(false);
  const [conflict, setConflict] = useState(false);
  const form = draft?.form ?? taskForm(task, day);
  const { title, type, date, start, end, taskKind, parent, duration } = form;
  function edit<K extends keyof TaskForm>(key: K, value: TaskForm[K]) {
    const next = { ...form, [key]: value };
    if (key === "date" && form.lastDay && form.date && value)
      next.lastDay = shiftDate(String(value), (Date.parse(form.lastDay) - Date.parse(form.date)) / 86400000);
    setDraft({ base: draft?.base ?? task, form: next });
    setSaved(false);
    setConflict(false);
  }
  const stale = draft && draft.base.revision !== task.revision;
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    const edit = prepareTaskEdit(draft.base, form, task);
    if (edit.status === "conflict") {
      setConflict(true);
      return;
    }
    if (edit.status === "unchanged" || (await mutate.updateTask(task.id, edit.patch))) {
      setDraft(undefined);
      setConflict(false);
      setSaved(true);
    }
  }
  return (
    <form className="editor" onSubmit={save}>
      <fieldset className="task-editor-fields" disabled={busy}>
        <label>
          Title
          <input
            data-edit-title
            required
            maxLength={240}
            value={title}
            onChange={(e) => edit("title", e.target.value)}
          />
        </label>
        <div className="field-pair">
          <label>
            Kind
            <select value={taskKind} onChange={(e) => edit("taskKind", kind.parse(e.target.value))}>
              {kind.options.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          <label>
            Estimated effort (minutes)
            <input
              type="number"
              min="1"
              max="525600"
              value={duration}
              onChange={(e) => edit("duration", e.target.value)}
            />
          </label>
        </div>
        {taskKind === "task" && <label>Deadline event
          <select value={form.deadlineEventId} onChange={e => edit("deadlineEventId", e.target.value)}>
            <option value="">Own due date</option>
            {plan.tasks.filter(t => t.kind === "event" && (t.due || t.id === form.deadlineEventId)).map(t =>
              <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
        </label>}
        {!form.deadlineEventId && <><PlannerDatePicker label="Due by" value={form.dueDay} placeholderDay={day} disabled={busy} onChange={value => edit("dueDay", value)} />
        <label>Due time (optional)
          <input type="time" disabled={!form.dueDay} value={form.dueTime} onChange={e=>edit("dueTime",e.target.value)}/>
        </label></>}
        <label>
          Schedule
          <select value={type} onChange={(e) => edit("type", e.target.value as typeof type)}>
            <option value="none">Unscheduled</option>
            <option value="day">Anytime on a day</option>
            <option value="fixed">Fixed time</option>
            <option value="window">Flexible window</option>
          </select>
        </label>
        {type === "day" && (
          <div className="field-pair">
            <PlannerDatePicker label="First day" required disabled={busy} value={date} onChange={value => edit("date", value)} />
            <PlannerDatePicker label="Last day (optional)" min={date} disabled={busy} value={form.lastDay} onChange={value => edit("lastDay", value)} />
          </div>
        )}
        {(type === "fixed" || type === "window") && (
          <div className="field-pair">
            <PlannerDatePicker label="Start" withTime required disabled={busy} value={start} onChange={value => edit("start", value)} />
            <PlannerDatePicker label="End" withTime required disabled={busy} min={start} value={end} onChange={value => edit("end", value)} />
          </div>
        )}
        <label>
          Parent task
          <select value={parent} onChange={(e) => edit("parent", e.target.value)}>
            <option value="">Top level</option>
            {plan.tasks
              .filter((t) => t.id !== task.id)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
          </select>
        </label>
        <div className="actions">
          <button type="submit" className="primary" disabled={busy || !draft || !title.trim()}>
            Save changes
          </button>
          {saved && <small role="status">Saved</small>}
          {stale && (
            <button
              type="button"
              onClick={() => {
                setDraft(undefined);
                setConflict(false);
              }}
            >
              Load latest task
            </button>
          )}
          {conflict && (
            <small role="alert">
              An edited field also changed elsewhere. Load the latest task to review it.
            </small>
          )}
        </div>
      </fieldset>
    </form>
  );
}

function OriginalInput({ id }: { id: string }) {
  const capture = useQuery({
    queryKey: ["planner", "capture", id],
    queryFn: async ({ signal }) =>
      taskCapture
        .nullable()
        .parse(
          (await api.GET("/api/tasks/{id}/capture", { params: { path: { id } }, signal })).data,
        ),
    staleTime: Infinity,
  });
  return (
    <div className="inspector-source">
      {capture.isPending ? (
        <small role="status">Loading original input…</small>
      ) : capture.isError ? (
        <div role="alert">
          {capture.error.message}{" "}
          <button type="button" onClick={() => void capture.refetch()}>
            Retry
          </button>
        </div>
      ) : capture.data ? (
        <>
          <pre>{capture.data.rawInput}</pre>
          <small>
            Notebook · <time dateTime={capture.data.notebookDate}>{capture.data.notebookDate}</time>
          </small>
        </>
      ) : (
        <small>No original input recorded.</small>
      )}
    </div>
  );
}

function EmailProvenance({ task, active }: { task: Task; active: boolean }) {
  const { details } = useTaskDetails(task, active);
  const sources = details?.emailProvenance;
  if (!sources?.length) return null;
  return (
    <InspectorSection title="From email" icon={Mail} count={sources.length} initiallyOpen>
      <div className="inspector-source">
        {sources.map((entry, idx) => {
          const link = gmailSourceLink(entry.sourceUrl);
          return (
            <div key={`${entry.provider}-${entry.receivedAt}-${idx}`}>
              <strong>{entry.subject || "Email message"}</strong>
              {entry.sender && <small>{entry.sender}</small>}
              {entry.evidence && <blockquote>{entry.evidence}</blockquote>}
              <small>
                {entry.role === "amended" ? "Updated from email" : "Created from email"} ·{" "}
                <time dateTime={new Date(entry.receivedAt).toISOString()}>
                  {new Date(entry.receivedAt).toLocaleString()}
                </time>
              </small>
              {link && (
                <div>
                  <a href={link} target="_blank" rel="noreferrer">
                    Open in Gmail ↗
                  </a>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </InspectorSection>
  );
}

export function TaskInspector({
  plan,
  task,
  graph,
  showGraph,
  select,
  close,
  openPlugins,
  mutate,
  busy,
  error,
  day,
}: {
  plan: Plan;
  task: Task;
  graph: boolean;
  showGraph: (v: boolean) => void;
  select: (id: string) => void;
  close: () => void;
  openPlugins: () => void;
  mutate: Mutate;
  busy: boolean;
  error: string;
  day: string;
}) {
  const [sub, setSub] = useState(""),
    [prereq, setPrereq] = useState("");
  const before = new Set(plan.edges.filter((e) => e.to === task.id).map((e) => e.from));
  const taskTitles = new Map(plan.tasks.map(t => [t.id, t.title]));
  const prompts = useInspectorPrompts(task.id);
  const children = plan.tasks.filter((t) => t.parentId === task.id);
  return (
    <aside
      id="task-inspector"
      className="task-inspector"
      aria-label="Task inspector"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.currentTarget.querySelector("dialog[open]")
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <header className="inspector-head">
        <PanelRight size={16} aria-hidden="true" />
        <strong>{task.kind === "event" ? "Event" : "Task"} inspector</strong>
        <button
          type="button"
          className="plain"
          aria-label="Close task inspector"
          title="Close (Esc)"
          onClick={close}
        >
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="inspector-body">
        <p className="inspector-id">
          {task.kind} / #{task.id.slice(0, 6)}
        </p>
        <h2>{task.title}</h2>
        <dl className="inspector-metadata">
          <div>
            <dt>Status</dt>
            <dd>{task.kind === "event" ? "Event" : task.completed ? "Done" : "Open"}</dd>
          </div>
          {task.schedule && (
            <div>
              <dt>Scheduled</dt>
              <dd>
                {scheduleStart(task.schedule).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                })}
                {timeRange(task) && " · " + timeRange(task)}
              </dd>
            </div>
          )}
        </dl>
        <div className="switcher inspector-tabs">
          <button aria-pressed={!graph} onClick={() => showGraph(false)}>
            Details
          </button>
          <button aria-pressed={graph} onClick={() => showGraph(true)}>
            Graph
          </button>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {graph && <DependencyGraph plan={plan} task={task} select={select} />}
        <div className="inspector-sections" hidden={graph}>
          <ItemDescription task={task} update={mutate.updateTask} busy={busy} />
          <ItemPlanning task={task} plan={plan} mutate={mutate} day={day} busy={busy} />
          {task.kind === "event" && <EventCalendarLink key={task.id} id={task.id} revision={task.revision} scheduled={task.schedule?.type === "day" || task.schedule?.type === "fixed"} />}
          <EmailProvenance task={task} active={!graph} />
          <InspectorSection title="Original input" icon={FileText}>
            <OriginalInput id={task.id} />
          </InspectorSection>
          {task.kind === "task" && <TaskGoalLinks taskId={task.id}/>}
          {task.deadlineEventId && <button onClick={() => select(task.deadlineEventId!)}>Deadline · {taskTitles.get(task.deadlineEventId)}</button>}
          <InspectorSection title={task.kind === "event" ? "Edit event" : "Edit task"} icon={PencilLine}>
            <TaskEditor task={task} plan={plan} day={day} mutate={mutate} busy={busy} />
          </InspectorSection>
          {task.schedule?.type === "fixed" && <ProposeTime task={task} />}
          <InspectorSection title="Relationships" icon={GitBranch} count={children.length + before.size}>
            <h3>Subtasks</h3>
            {children.map((t) => (
              <button className="relation" key={t.id} onClick={() => select(t.id)}>
                {t.completed ? "✓ " : ""}
                {t.title} ›
              </button>
            ))}
            <form
              className="inline-form"
              onSubmit={async (e) => {
                e.preventDefault();
                if (
                  await mutate.createTask({
                    title: sub,
                    parentId: task.id,
                    titleContext: {
                      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                      defaultDate: task.schedule?.type === "day" ? task.schedule.date
                        : task.schedule ? dayKey(new Date(task.schedule.start)) : undefined,
                    },
                  })
                )
                  setSub("");
              }}
            >
              <input
                aria-label="Subtask title"
                placeholder="Subtask title"
                value={sub}
                maxLength={240}
                onChange={(e) => setSub(e.target.value)}
              />
              <button type="submit" disabled={busy || !sub.trim()}>
                Add subtask
              </button>
            </form>
            {plan.edges.some(edge=>edge.from===task.id) && <><h3>Unblocks</h3>{plan.edges.filter(edge=>edge.from===task.id).map(edge=><button type="button" className="relation" key={edge.to} onClick={()=>select(edge.to)}>{taskTitles.get(edge.to)}</button>)}</>}
            <h3>Prerequisites</h3>
            {Array.from(before, (id) => (
              <div className="section-head" key={id}>
                <button className="relation" onClick={() => select(id)}>
                  {taskTitles.get(id)}
                </button>
                <button
                  className="plain"
                  disabled={busy}
                  onClick={() => void mutate.removeDependency(id, task.id)}
                >
                  Unlink
                </button>
              </div>
            ))}
            <form
              className="inline-form"
              onSubmit={async (e) => {
                e.preventDefault();
                if (prereq && (await mutate.addDependency(prereq, task.id))) setPrereq("");
              }}
            >
              <select
                aria-label="Prerequisite task"
                value={prereq}
                onChange={(e) => setPrereq(e.target.value)}
              >
                <option value="">Choose task…</option>
                {plan.tasks
                  .filter((t) => t.id !== task.id && !before.has(t.id))
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
              </select>
              <button type="submit" disabled={busy || !prereq}>
                Add prerequisite
              </button>
            </form>
          </InspectorSection>
          <InspectorSection title="Plugin types" icon={Shapes} initiallyOpen>
            <TaskSubtypes
              task={task}
              active={!graph}
              openPlugins={openPlugins}
              renderPrompts={(typeId) =>
                prompts
                  .filter((p) => p.typeId === typeId && !p.skipped)
                  .map((p) => <InspectorPrompt key={p.id} task={task} prompt={p} />)
              }
            />
          </InspectorSection>
          <SkippedHints taskId={task.id} prompts={prompts} />
          <div className="inspector-actions">
            {task.kind === "task" && <button
              type="button"
              disabled={busy}
              onClick={() =>
                void mutate.updateTask(task.id, {
                  revision: task.revision,
                  completed: !task.completed,
                })
              }
            >
              <Check size={13} aria-hidden="true" />
              {task.completed ? "Reopen" : "Complete"}
            </button>}
            <button
              className="danger"
              disabled={busy}
              onClick={async () => {
                if (
                  window.confirm(
                    "Delete this task, its notebook references, and its prerequisite links? Its subtasks will be kept.",
                  ) &&
                  (await mutate.deleteTask(task.id))
                )
                  close();
              }}
            >
              Delete task
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
