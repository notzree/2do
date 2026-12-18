import { Modal } from "./modal.tsx";
import { Button } from "./ui/button.tsx";
import { TaskStatusPicker } from "./task-status-picker.tsx";
import { Subtasks } from "./subtasks.tsx";
import {ItemPlanning} from "./planning-items.tsx";
import { ItemDescription } from "./item-description.tsx";
import { TaskEditor } from "./task-editor.tsx";
import { TaskTitle } from "./task-title.tsx";
import { ReminderPicker } from "./item-reminder.tsx";
import { startTaskComment } from "./chats.ts";
import { EventCalendarLink } from "./connections.tsx";
import { useInspectorPrompts } from "./task-summary-api.ts";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CalendarDays, CalendarRange, ChevronRight, FileText, GitBranch, List, Mail,
  MessageSquarePlus, PencilLine, Shapes, Trash2,
} from "lucide-react";
import { taskCapture } from "@2do/api/notebook";
import type { Task, Plan } from "@2do/api/plan";
import { dueLabel, formatDate, scheduleStart, timeRange } from "./calendar.ts";
import { DependencyGraph } from "./graph.tsx";
import type { Mutate } from "./use-plan.ts";
import { api, planKey, queryClient } from "./query.ts";
import { InspectorPrompt, SkippedHints } from "./task-hints.tsx";
import { ProposeTime } from "./review-inbox.tsx";
import { TaskOrganization } from "./task-organization.tsx";
import { TaskSubtypes, useTaskDetails } from "./task-subtypes.tsx";
import { gmailSourceLink } from "./agent-inbox-api.ts";
import { shiftDate } from "./task-edits.ts";
import { InspectorSection } from "./inspector-section.tsx";
import "./task-inspector.css";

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
        {sources.map((entry) => {
          const link = gmailSourceLink(entry.sourceUrl);
          return (
            <div key={`${entry.provider}-${entry.receivedAt}-${entry.sourceUrl}-${entry.role}`}>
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

type InspectorProps = {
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
};

function Relationships({ plan, task, mutate, busy, select }: Pick<InspectorProps,
  "plan" | "task" | "mutate" | "busy" | "select">) {
  const [prereq, setPrereq] = useState("");
  const before = new Set(plan.edges.filter((e) => e.to === task.id).map((e) => e.from));
  const after = plan.edges.filter((e) => e.from === task.id);
  const titles = new Map(plan.tasks.map(t => [t.id, t.title]));
  return (
    <InspectorSection title="Dependencies" icon={GitBranch} count={before.size + after.length}>
      {after.length > 0 && <><h3>Unblocks</h3>{after.map(edge => (
        <Button variant="ghost" className="relation" key={edge.to} onClick={() => select(edge.to)}>
          {titles.get(edge.to)}
        </Button>
      ))}</>}
      <h3>Prerequisites</h3>
      {Array.from(before, id => (
        <div className="section-head" key={id}>
          <Button variant="ghost" className="relation" onClick={() => select(id)}>
            {titles.get(id)}
          </Button>
          <Button variant="ghost" size="xs" disabled={busy}
            onClick={() => void mutate.removeDependency(id, task.id)}>
            Unlink
          </Button>
        </div>
      ))}
      <form className="inline-form" onSubmit={async (e) => {
        e.preventDefault();
        if (prereq && (await mutate.addDependency(prereq, task.id))) setPrereq("");
      }}>
        <select aria-label="Prerequisite task" value={prereq} onChange={(e) => setPrereq(e.target.value)}>
          <option value="">Choose task…</option>
          {plan.tasks.filter(t => t.id !== task.id && !before.has(t.id))
            .map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
        </select>
        <Button type="submit" size="xs" disabled={busy || !prereq}>Add prerequisite</Button>
      </form>
    </InspectorSection>
  );
}

function Schedule({ task, edit }: { task: Task; edit: () => void }) {
  const scheduled = task.schedule;
  const end = scheduled?.type === "day" && scheduled.endDateExclusive
    ? new Date(shiftDate(scheduled.endDateExclusive, -1) + "T00:00:00") : null;
  const start = scheduled ? scheduleStart(scheduled)
    : task.currentDay ? new Date(task.currentDay + "T00:00:00") : null;
  const date = start ? formatDate(start, { weekday: "short", month: "short", day: "numeric" }) : "";
  return (
    <button className="task-schedule" type="button" title="Edit dates and effort" onClick={edit}>
      <CalendarDays size={16} aria-hidden="true" />
      <span>
        {date || (task.workSessions?.length ? "Work sessions" : "Set a date")}
        {end && " – " + formatDate(end, { month: "short", day: "numeric" })}
        {timeRange(task) && " · " + timeRange(task)}
        {task.durationMinutes && " · " + task.durationMinutes + " min"}
      </span>
      {task.due && <span className="task-deadline"><CalendarRange size={16} /> {dueLabel(task)}</span>}
    </button>
  );
}

function TaskDetails({ task, plan, day, mutate, busy, select, openPlugins, graph }: InspectorProps) {
  const prompts = useInspectorPrompts(task.id);
  const children = plan.tasks.filter((t) => t.parentId === task.id);
  const deadline = task.deadlineEventId && plan.tasks.find((t) => t.id === task.deadlineEventId);
  return (
    <div className="inspector-sections" hidden={graph}>
      <div className="task-content">
        <ItemDescription task={task} update={mutate.updateTask} busy={busy} />
        {(task.kind === "task" || children.length > 0) && (
          <Subtasks parent={task} tasks={children} mutate={mutate} busy={busy} inspect={child => select(child.id)} />
        )}
        <TaskOrganization task={task} update={mutate.updateTask} busy={busy} />
        <EmailProvenance task={task} active={!graph} />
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
      </div>
      <div className="task-structure">
        <h2>Planning</h2>
        {deadline && <Button variant="ghost" onClick={() => select(deadline.id)}>Deadline · {deadline.title}</Button>}
        <ItemPlanning task={task} plan={plan} mutate={mutate} day={day} busy={busy} />
        {task.kind === "event" && <EventCalendarLink key={task.id} id={task.id} revision={task.revision} scheduled={task.schedule?.type === "day" || task.schedule?.type === "fixed"} />}
        {task.schedule?.type === "fixed" && <ProposeTime task={task} />}
        <Relationships plan={plan} task={task} mutate={mutate} busy={busy} select={select} />
        <InspectorSection title="Original input" icon={FileText}>
          <OriginalInput id={task.id} />
        </InspectorSection>
      </div>
    </div>
  );
}

export function TaskContent({ task, plan, ...props }: Omit<InspectorProps, "task" | "plan"> & {
  task?: Task;
  plan?: Plan;
}) {
  if (!plan || !task) {
    if (props.error) return <p role="alert" className="error">{props.error}{" "}
      <Button onClick={() => void queryClient.invalidateQueries({ queryKey: planKey, exact: true })}>Retry</Button>
    </p>;
    return <p role="status">{plan ? "This task is no longer available." : "Opening task…"}</p>;
  }
  return <TaskInspector task={task} plan={plan} {...props} />;
}

export function TaskInspector(props: InspectorProps) {
  const { task, plan, day, graph, showGraph, select, close, mutate, busy, error } = props;
  const [editing, setEditing] = useState(false);
  const [seenDetails, setSeenDetails] = useState(!graph);
  const parent = task.parentId && plan.tasks.find((t) => t.id === task.parentId);
  const kind = task.kind === "event" ? "Event" : "Task";
  return (
    <>
      <div className="task-heading">
        {parent && <>
          <Button variant="ghost" size="xs" onClick={() => select(parent.id)}>{parent.title}</Button>
          <ChevronRight size={14} aria-hidden="true" />
        </>}
        <span>{kind}</span>
      </div>
      <h1 className="task-page-title">
        <TaskTitle task={task} update={mutate.updateTask} className="task-rename" title="Rename">
          {task.title}
        </TaskTitle>
      </h1>
      <div className="task-page-meta">
        <TaskStatusPicker task={task} update={mutate.updateTask} busy={busy} />
        <Schedule task={task} edit={() => setEditing(true)} />
      </div>
      <div className="task-actions">
        <Button size="xs" onClick={() => setEditing(true)}>
          <PencilLine /> Edit {kind.toLowerCase()}
        </Button>
        {task.status === "planned" && <ReminderPicker task={task} label="Remind me" />}
        <Button size="xs" variant="ghost" onClick={() => startTaskComment(task.id, task.title)}>
          <MessageSquarePlus /> Comment
        </Button>
        <Button size="xs" variant="ghost" aria-pressed={graph} onClick={() => {
          setSeenDetails(true);
          showGraph(!graph);
        }}>
          {graph ? <><List /> Details</> : <><GitBranch /> Graph</>}
        </Button>
      </div>
      {error && !editing && <p className="error" role="alert">{error}</p>}
      {editing && <TaskEditor task={task} plan={plan} day={day} mutate={mutate}
        busy={busy} close={() => setEditing(false)} error={error} />}
      {graph && <DependencyGraph plan={plan} task={task} select={select} />}
      {(!graph || seenDetails) && <TaskDetails {...props} />}
      {!graph && <DeleteTask task={task} busy={busy} remove={mutate.deleteTask} close={close} error={error} />}
    </>
  );
}

function DeleteTask({ task, busy, remove, close, error }: {
  task: Task;
  busy: boolean;
  remove: Mutate["deleteTask"];
  close: () => void;
  error: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const cancel = () => setConfirming(false);
  return (
    <div className="inspector-actions">
      <Button variant="destructive" size="xs" disabled={busy} onClick={() => setConfirming(true)}>
        <Trash2 /> Delete task
      </Button>
      {confirming && (
        <Modal alert className="delete-task-dialog" title="Delete task?" close={cancel}>
          <p>Deleting “{task.title}” removes its notebook references and prerequisite links. Its subtasks will be kept.</p>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="actions">
            <Button onClick={cancel}>Cancel</Button>
            <Button variant="destructive" disabled={busy} onClick={async () => {
              if (await remove(task.id)) close();
            }}>
              Delete task
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
