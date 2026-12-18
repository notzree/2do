import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  CalendarClock,
  CircleCheck,
  CornerDownRight,
  Inbox,
  LockKeyhole,
  Mail,
  SlidersHorizontal,
  Sparkles,
  Target,
} from "lucide-react";
import {
  feedbackFor, priorityQuery, priorityTime, usePriorityFeedback,
  type Choice, type Priorities as Snapshot,
} from "./priority-tuning-query.ts";
import { ActiveFocus, FeedbackNotice, PriorityQuestion, PriorityTuningDialog } from "./priority-tuning.tsx";
import { captureChatTask, newSideChat, selectChat, setDraft, useChats } from "./chats.ts";
import { openAgents } from "./agents-navigation.ts";
import type { Mutate } from "./use-plan.ts";
import { Button } from "./ui/button.tsx";
import "./daily-priorities.css";

type Inspect = (id: string) => void;
type Item = Snapshot["ready"][number];
type Props = { inspect: Inspect; update: Mutate["updateTask"]; busy: boolean; openDay: () => void };

function ask() {
  const draft = useChats.getState().composers.me;
  captureChatTask();
  const id =
    draft?.busy || draft?.draft || draft?.attachment || draft?.replyTarget ? newSideChat() : "me";
  setDraft(
    id,
    "What should I work on next? Check my priorities and calendar, explain the tradeoffs, and suggest a realistic order for today.",
  );
  if (id === "me") selectChat(id);
}

function ReadyItem({ item, inspect, busy, update }: Omit<Props, "openDay"> & { item: Item }) {
  const [failed, setFailed] = useState(false);
  return (
    <li className="priority-item">
      <input
        type="checkbox"
        className="task-checkbox"
        disabled={busy}
        aria-label={"Complete " + item.title}
        checked={false}
        onChange={async () => {
          setFailed(!(await update(item.id, { revision: item.revision, status: "completed" })));
        }}
      />
      <button className="priority-detail" type="button" onClick={() => inspect(item.id)}>
        <strong>{item.title}</strong>
        <span className="priority-meta">
          {item.reason}
          {item.goal && (
            <span>
              <Target size={12} aria-hidden="true" />
              {item.goal}
            </span>
          )}
          {item.tags.slice(0, 2).map((tag) => (
            <span key={tag}>#{tag}</span>
          ))}
        </span>
      </button>
      {item.minutes !== null && <small>{item.minutes} min</small>}
      {failed && (
        <small role="alert">This task changed or couldn't be saved. Reopen it to check.</small>
      )}
    </li>
  );
}

function ComingUp({
  snapshot,
  inspect,
  openDay,
  timeZone,
}: Pick<Props, "inspect" | "openDay"> & { snapshot: Snapshot; timeZone: string }) {
  const { commitment, blocked, mail } = snapshot;
  return (
    <aside className="priority-aside">
      <h2>
        <CalendarClock /> Today
      </h2>
      {commitment && (
        <button className="priority-link" onClick={() => inspect(commitment.id)}>
          <strong>{commitment.title}</strong>
          <small>
            <time dateTime={commitment.start}>{priorityTime(commitment.start, snapshot.day, timeZone)}</time>
            {" – "}
            <time dateTime={commitment.end}>{priorityTime(commitment.end, snapshot.day, timeZone)}</time>
          </small>
        </button>
      )}
      <Button size="xs" variant="ghost" onClick={openDay}>
        Open today <ArrowUpRight />
      </Button>
      {!!blocked.length && (
        <section>
          <h2>
            <LockKeyhole /> Waiting on
          </h2>
          {blocked.map((row) => (
            <button key={row.id} className="priority-link" onClick={() => inspect(row.id)}>
              {row.title}
              <small>
                <CornerDownRight aria-hidden="true" size={12} />
                {row.blocker}
              </small>
            </button>
          ))}
        </section>
      )}
      {!!mail.length && (
        <section>
          <h2>
            <Mail /> Email to review
          </h2>
          {mail.map((row) => (
            <button
              key={row.id}
              className="priority-link"
              onClick={() => openAgents({ page: "item", id: row.id })}
            >
              {row.title}
              <small>
                {row.kind === "question" ? "Answer question" : "Review proposal"}{" "}
                <ArrowUpRight size={12} />
              </small>
            </button>
          ))}
        </section>
      )}
    </aside>
  );
}

function ReadyList({ snapshot, inspect, update, busy, openDay }: Props & { snapshot: Snapshot }) {
  if (!snapshot.ready.length) return (
    <div className="priority-empty">
      <Inbox size={19} aria-hidden="true" />
      <p>{snapshot.blocked.length
        ? "No tasks are ready yet. Check the open prerequisites."
        : "Nothing waiting on you right now."}</p>
      <Button onClick={openDay}>Open today</Button>
    </div>
  );
  return (
    <ol className="priority-list">
      {snapshot.ready.map(item => (
        <ReadyItem key={item.id} item={item} busy={busy} inspect={inspect} update={update} />
      ))}
    </ol>
  );
}

export function DailyPriorities(props: Props) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { data, error, refetch, isPending } = useQuery(priorityQuery(timeZone));
  const feedback = usePriorityFeedback(timeZone);
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  function send(choice: Choice) {
    if (!data || feedback.isPending) return;
    const request = feedbackFor(data, timeZone, choice);
    if (!request) return;
    feedback.mutate(request, { onSuccess: () => {
      // The inline question or focus button may disappear after the response.
      // Leave focus alone if the user has already moved to another control.
      if (!editing) requestAnimationFrame(() => {
        if (document.activeElement === document.body) trigger.current?.focus({ preventScroll: true });
      });
    } });
  }
  const controls = data?.tuning ? { tuning: data.tuning, send, pending: feedback.isPending } : null;
  return (
    <div className="daily-priorities">
      <section aria-label="Recommended tasks">
        <div className="priority-head">
          <h2>
            <CircleCheck aria-hidden="true" />
            <span>Up next{data?.availableAt && <> after{" "}
              <time dateTime={data.availableAt}>{priorityTime(data.availableAt, data.day, timeZone)}</time>
            </>}</span>
          </h2>
          <div className="priority-tools">
            {controls && <Button size="xs" variant="ghost" ref={trigger} aria-haspopup="dialog"
              aria-label="Tune priorities" title="Tune priorities"
              onClick={() => setEditing(true)}><SlidersHorizontal /> Tune</Button>}
            <Button variant="ghost" size="xs" onClick={ask} title="Draft a question in Quick chat">
              <Sparkles /> Plan with AI
            </Button>
          </div>
        </div>
        {controls && <ActiveFocus {...controls} />}
        {isPending && (
          <div className="priority-skeleton" role="status" aria-label="Finding ready tasks" />
        )}
        {error && (
          <p role="alert">
            {error.message} <Button onClick={() => void refetch()}>Retry</Button>
          </p>
        )}
        {data && <ReadyList {...props} snapshot={data} />}
        {controls && <PriorityQuestion {...controls} />}
        {editing && controls ? (
          <PriorityTuningDialog tuning={controls.tuning} send={send} feedback={feedback}
            close={() => setEditing(false)} />
        ) : <FeedbackNotice feedback={feedback} />}
      </section>
      {data && <ComingUp snapshot={data} inspect={props.inspect} openDay={props.openDay} timeZone={timeZone} />}
    </div>
  );
}
