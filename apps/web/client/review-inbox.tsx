import { PlannerDatePicker } from "./planner-date-picker.tsx";
import { SavedProposalChanges } from "./proposal-changes.tsx";
import { resolveDeviceChange, useDeviceReceipts, useDeviceErrors } from "./agent-workspace.ts";
import { ProviderQuestion } from "./provider-question.tsx";
import { useContext, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ConversationInbox } from "./conversation-inbox.ts";
import {
  Archive,
  CalendarClock,
  Check,
  Ellipsis,
  Mail,
  MailOpen,
  MessageCircle,
} from "lucide-react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import type { Task } from "@2do/api/plan";
import { api, queryClient } from "./query.ts";
import { reviewKey } from "./planner-cache.ts";
import { localTime } from "./task-edits.ts";
import type { InboxItem } from "@2do/api/agent-inbox";
import {
  gmailSourceLink,
  inboxItemQuery,
  decideItem,
  inboxKey,
  markItem,
  type InboxDecision,
} from "./agent-inbox-api.ts";
import { useOpenProposalComment, selectChat, setDraft } from "./chats.ts";
import { openAgents } from "./agents-navigation.ts";
import { extractSenderEmail } from "@2do/api/agent-memory";
import { memoryKey } from "./email-playbook-settings.tsx";
import "./review-inbox.css";

export function ProposeTime({ task }: { task: Task }) {
  const [draft, setDraft] = useState<{
    start: string;
    end: string;
    reason: string;
    revision: number;
    id: string;
  }>();
  const save = useMutation({
    mutationFn: async (input: NonNullable<typeof draft>) =>
      api.POST("/api/review", {
        body: {
          id: input.id,
          revision: input.revision,
          taskId: task.id,
          reason: input.reason.trim() || "Proposed time change",
          after: {
            type: "fixed",
            start: new Date(input.start).toISOString(),
            end: new Date(input.end).toISOString(),
          },
        },
      }),
    onSuccess: () => {
      setDraft(undefined);
      void queryClient.invalidateQueries({ queryKey: reviewKey });
      void queryClient.invalidateQueries({ queryKey: inboxKey });
    },
  });
  const schedule = task.schedule;
  if (schedule?.type !== "fixed" || task.status !== "planned") return null;
  function edit(patch: Partial<NonNullable<typeof draft>>) {
    setDraft((current) => current && { ...current, ...patch, id: crypto.randomUUID() });
    save.reset();
  }
  const valid =
    draft &&
    Date.parse(draft.end) > Date.parse(draft.start) &&
    (draft.start !== localTime(schedule.start) || draft.end !== localTime(schedule.end));
  return (
    <section className="propose-time">
      {!draft ? (
        <button
          type="button"
          onClick={() => {
            save.reset();
            setDraft({
              id: crypto.randomUUID(),
              revision: task.revision,
              reason: "",
              start: localTime(schedule.start),
              end: localTime(schedule.end),
            });
          }}
        >
          <CalendarClock size={14} /> Propose new time
        </button>
      ) : (
        <form
          className="editor"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) save.mutate(draft);
          }}
        >
          <PlannerDatePicker label="Proposed start" withTime required value={draft.start}
            onChange={start => {
              const duration = Date.parse(draft.end) - Date.parse(draft.start);
              edit(
                Number.isFinite(Date.parse(start)) && duration > 0
                  ? {
                      start,
                      end: localTime(new Date(Date.parse(start) + duration).toISOString()),
                    }
                  : { start },
              );
            }}
          />
          <PlannerDatePicker label="Proposed end" withTime required min={draft.start} value={draft.end}
            onChange={end => edit({ end })} />
          <label>
            Reason (optional)
            <input
              maxLength={500}
              value={draft.reason}
              onChange={(e) => edit({ reason: e.target.value })}
            />
          </label>
          <div className="actions">
            <button type="submit" disabled={!valid || save.isPending}>
              Send for review
            </button>
            <button type="button" disabled={save.isPending} onClick={() => setDraft(undefined)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {save.isSuccess && (
        <small role="status">
          {save.data.data?.status === "pending"
            ? "Added to Needs attention"
            : "This proposal has already been reviewed."}
        </small>
      )}
      {save.isError && <small role="alert">{save.error.message}</small>}
    </section>
  );
}

type RequestedInboxAction = "read" | "unread" | "archive" | "undoTime";
function DeviceControls({ item }: { item: InboxItem }) {
  const id = item.deviceCallId;
  const local = useDeviceReceipts((s) => s.receipts[id ?? ""]);
  const error = useDeviceErrors((s) => s.errors[id ?? ""]);
  if (!id || local?.status !== "waiting")
    return <small>Open the original browser tab to review this preview.</small>;
  return (
    <div className="actions">
      <button onClick={() => void resolveDeviceChange(id, true)}>Apply on this device</button>
      <button onClick={() => void resolveDeviceChange(id, false)}>Decline</button>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
function DecisionControls({
  item,
  feedback,
}: {
  item: InboxItem;
  feedback: (value: string) => void;
}) {
  const [answer, setAnswer] = useState("");
  const [revising, setRevising] = useState(false);
  const decide = useMutation({
    mutationFn: (body: InboxDecision) => decideItem(item.id, body),
    onSuccess: (_, { decision }) =>
      feedback(
        decision === "approve"
          ? "Approved."
          : decision === "answer"
            ? "Answer saved."
            : decision === "revise"
              ? "Changes requested."
              : "Rejected.",
      ),
  });
  return (
    <>
      {item.elicitation && (
        <ProviderQuestion
          key={item.id + ":" + item.version}
          busy={decide.isPending}
          request={item.elicitation}
          respond={(elicitation) =>
            decide.mutate({ decision: "answer", version: item.version, elicitation })
          }
        />
      )}
      {item.kind === "question" && !item.elicitation && (
        <form
          className="inbox-answer"
          onSubmit={(e) => {
            e.preventDefault();
            if (answer.trim())
              decide.mutate({ decision: "answer", version: item.version, answer: answer.trim() });
          }}
        >
          {item.choices.length ? (
            <label>
              Answer
              <select
                aria-label="Answer"
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                required
              >
                <option value="">Choose an answer</option>
                {item.choices.map((choice) => (
                  <option key={choice}>{choice}</option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              Answer
              <input
                aria-label="Answer"
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                required
                maxLength={1000}
              />
            </label>
          )}
          <button type="submit" disabled={!answer.trim() || decide.isPending}>
            Send answer
          </button>
          <button
            type="button"
            disabled={decide.isPending}
            onClick={() => decide.mutate({ decision: "reject", version: item.version })}
          >
            Decline
          </button>
        </form>
      )}
      {revising && (
        <form
          className="inbox-answer"
          onSubmit={(e) => {
            e.preventDefault();
            if (answer.trim())
              decide.mutate({ version: item.version, decision: "revise", answer: answer.trim() });
          }}
        >
          <label>
            Requested changes
            <input
              autoFocus
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              maxLength={2000}
              required
            />
          </label>
          <button type="submit" disabled={!answer.trim() || decide.isPending}>
            Send revision request
          </button>
        </form>
      )}
      {item.source === "device" && <DeviceControls item={item} />}
      {item.kind === "proposal" && item.source !== "device" && (
        <div className="actions">
          <button
            type="button"
            className="primary"
            disabled={decide.isPending}
            onClick={() => decide.mutate({ version: item.version, decision: "approve" })}
          >
            Approve
          </button>
          <button
            type="button"
            disabled={decide.isPending}
            onClick={() => decide.mutate({ version: item.version, decision: "reject" })}
          >
            Reject
          </button>
          <button type="button" disabled={decide.isPending} onClick={() => setRevising(true)}>
            Request changes
          </button>
        </div>
      )}
      {decide.error && <p role="alert">{decide.error.message}</p>}
    </>
  );
}
function OutcomeActions({ item, feedback }: { item: InboxItem; feedback: (text: string) => void }) {
  const linked=useQuery({queryKey:["planner","reminder-target",item.taskId],enabled:!!item.reminderId&&!!item.taskId,queryFn:async()=>(await api.GET("/api/tasks/{id}",{params:{path:{id:item.taskId!}}})).data!});
  const reminder = useMutation({
    mutationFn: async (action: "snooze" | "dismiss" | "complete") => {
      if (!item.reminderId) return;
      const params = { path: { id: item.reminderId } };
      if(action==="complete" && linked.data?.kind==="task"){
        await api.PATCH("/api/tasks/{id}",{params:{path:{id:linked.data.id}},body:{revision:linked.data.revision,completed:true}});
        await queryClient.invalidateQueries({queryKey:["planner"]});
      }else if (action === "snooze")
        await api.POST("/api/reminders/{id}/snooze", {
          params,
          body: { occurrence: item.id, minutes: 10 },
        });
      else await api.POST("/api/reminders/{id}/dismiss", { params, body: { occurrence: item.id } });
      await queryClient.invalidateQueries({ queryKey: inboxKey });
    },
    onSuccess: (_, action) =>
      feedback(action === "complete" ? "Task completed." : action === "snooze" ? "Snoozed for 10 minutes." : "Reminder dismissed."),
  });
  const undo = useMutation({
    mutationFn: async () => {
      await api.POST("/api/review/{id}/undo", { params: { path: { id: item.id } } });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["planner"] }),
  });
  const error = reminder.error ?? undo.error;
  return (
    <>
      {item.reminderId && !reminder.isSuccess && (
        <>
          <button
            type="button"
            disabled={reminder.isPending}
            onClick={() => reminder.mutate("snooze")}
          >
            Snooze 10 min
          </button>
          {linked.data?.kind==="task" && linked.data.status === "planned" && <button type="button" disabled={reminder.isPending} onClick={()=>reminder.mutate("complete")}>Complete task</button>}
          <button
            type="button"
            disabled={reminder.isPending}
            onClick={() => reminder.mutate("dismiss")}
          >
            Dismiss
          </button>
        </>
      )}
      {item.taskId && (
        <button
          type="button"
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent("agent-workspace-command", {
                detail: {
                  action: { command: "inspectTask", taskId: item.taskId },
                  reply: (ok: boolean | Promise<boolean>) => {
                    void Promise.resolve(ok)
                      .then((opened) => {
                        if (!opened) feedback("This task is unavailable.");
                      })
                      .catch(() => {
                        feedback("This task is unavailable.");
                      });
                  },
                },
              }),
            )
          }
        >
          View task
        </button>
      )}
      {item.source === "review" && item.status === "applied" && (
        <button type="button" disabled={undo.isPending} onClick={() => undo.mutate()}>
          Undo time change
        </button>
      )}
      {error && <small role="alert">{error.message}</small>}
    </>
  );
}
function ReceiptMenu({
  item,
  busy,
  onMark,
  onDiscuss,
}: {
  item: InboxItem;
  busy: boolean;
  onMark: (patch: { read?: boolean; archived?: boolean }) => void;
  onDiscuss?: () => void;
}) {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        type="button"
        className="receipt-menu-toggle"
        title="More actions"
        aria-label={"More actions for " + item.title}
      >
        <Ellipsis size={17} aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="receipt-menu" align="end" sideOffset={4} collisionPadding={8}>
          {onDiscuss && (
            <Menu.Item onSelect={onDiscuss}>
              <MessageCircle size={14} />
              Discuss
            </Menu.Item>
          )}
          <Menu.Item disabled={busy} onSelect={() => onMark({ read: !item.read })}>
            {item.read ? <Mail size={14} /> : <MailOpen size={14} />}{" "}
            {item.read ? "Mark unread" : "Mark read"}
          </Menu.Item>
          {item.status !== "pending" && !item.archived && (
            <Menu.Item disabled={busy} onSelect={() => onMark({ archived: true })}>
              <Archive size={14} /> Archive
            </Menu.Item>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

// Only shorten generated titles whose named task appears in the receipt below.
function receiptHeading(item: InboxItem) {
  for (const { field, before, after } of item.changes) {
    if (!/^task [\da-f-]{36}$/i.test(field)) continue;
    const task = before ?? after;
    if (!task || typeof task !== "object" || !("title" in task)) continue;
    if (before === null && item.title === "Create Task · " + task.title) return "Create task";
    if (after === null && item.title === "Delete Task · " + task.title) return "Delete task";
  }
  return item.title;
}

function ProviderFollowUp({ id, provider }: { id: string; provider: string }) {
  const card = useContext(ConversationInbox).get(id);
  const detail = useQuery({
    ...inboxItemQuery(id),
    enabled: !card,
    refetchInterval: query => query.state.data?.status === "pending" ? 20_000 : false,
  });
  const status = (card?.item ?? detail.data)?.status;
  return (
    <div className="provider-follow-up">
      <p>{status === "pending"
        ? `${provider} is waiting for another response.`
        : status === "answered"
          ? "The next request was also answered."
          : "Your response led to a follow-up request."}</p>
      {status === "pending" && (
        <button type="button" onClick={() => openAgents({ page: "item", id })}>
          Review next request
        </button>
      )}
    </div>
  );
}

function EmailPreviewCard({
  item,
  feedback,
}: {
  item: InboxItem;
  feedback: (text: string) => void;
}) {
  const preview = item.emailPreview!;
  const editable =
    item.status === "pending" || (item.status === "failed" && Boolean(preview.threadStale));
  const [subject, setSubject] = useState(preview.subject);
  const [body, setBody] = useState(preview.body);
  const decide = useMutation({
    mutationFn: (payload: InboxDecision) => decideItem(item.id, payload),
    onSuccess: (_, payload) => {
      if (payload.decision === "reject") feedback("Email proposal rejected.");
      else if (payload.emailAction === "draft" || preview.mode === "draft" || !preview.allowSend)
        feedback("Waiting to save the draft in Gmail.");
      else feedback("Reply approved. Waiting to send.");
    },
  });

  const canSend = preview.allowSend !== false;
  const newRecipients = preview.newRecipients ?? [];
  const editedEmail = { subject: subject.trim() || preview.subject, body: body.trim() || preview.body };

  return (
    <div className="email-preview-card" data-mode={preview.mode}>
      <dl className="email-preview-headers">
        <div>
          <dt>From</dt>
          <dd>{preview.account}</dd>
        </div>
        <div>
          <dt>To</dt>
          <dd>{preview.to.join(", ")}</dd>
        </div>
        {preview.cc && preview.cc.length > 0 && (
          <div>
            <dt>Cc</dt>
            <dd>{preview.cc.join(", ")}</dd>
          </div>
        )}
      </dl>

      {newRecipients.length > 0 && (
        <p className="email-preview-warning" role="alert">
          New recipient not on the original thread: {newRecipients.join(", ")}
        </p>
      )}
      {preview.threadStale && (
        <p className="email-preview-warning" role="alert">
          A newer reply arrived in this thread after this message was prepared. Review before sending.
        </p>
      )}

      {editable ? (
        <div className="email-preview-editor">
          <label>
            Subject
            <input
              aria-label="Email subject"
              value={subject}
              maxLength={240}
              disabled={decide.isPending}
              onChange={(e) => setSubject(e.target.value)}
            />
          </label>
          <label>
            Message
            <textarea
              aria-label="Email body"
              rows={5}
              maxLength={12000}
              value={body}
              disabled={decide.isPending}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
          <div className="actions">
            {item.status === "failed" && preview.threadStale ? (
              <>
                {canSend && (
                  <button
                    type="button"
                    className="primary"
                    disabled={decide.isPending || !editedEmail.body}
                    onClick={() =>
                      decide.mutate({
                        version: item.version,
                        decision: "approve",
                        emailAction: "send",
                        editedEmail,
                        forceStaleThread: true,
                      })
                    }
                  >
                    Send anyway
                  </button>
                )}
                <button
                  type="button"
                  disabled={decide.isPending || !editedEmail.body}
                  onClick={() =>
                    decide.mutate({
                      version: item.version,
                      decision: "approve",
                      emailAction: "draft",
                      editedEmail,
                    })
                  }
                >
                  Save as Draft instead
                </button>
              </>
            ) : (
              <>
                {preview.mode === "send" && canSend && (
                  <button
                    type="button"
                    className="primary"
                    disabled={decide.isPending || !editedEmail.body}
                    onClick={() =>
                      decide.mutate({
                        version: item.version,
                        decision: "approve",
                        emailAction: "send",
                        editedEmail,
                      })
                    }
                  >
                    Approve &amp; Send
                  </button>
                )}
                <button
                  type="button"
                  className={preview.mode === "draft" || !canSend ? "primary" : undefined}
                  disabled={decide.isPending || !editedEmail.body}
                  onClick={() =>
                    decide.mutate({
                      version: item.version,
                      decision: "approve",
                      emailAction: "draft",
                      editedEmail,
                    })
                  }
                >
                  {preview.mode === "send" && canSend ? "Save as Draft" : "Save Draft"}
                </button>
                <button
                  type="button"
                  disabled={decide.isPending}
                  onClick={() => decide.mutate({ version: item.version, decision: "reject" })}
                >
                  Reject
                </button>
              </>
            )}
          </div>
          {decide.error && <p role="alert">{decide.error.message}</p>}
        </div>
      ) : (
        <div className="email-preview-readonly">
          <p className="email-preview-subject">
            <strong>{preview.subject}</strong>
          </p>
          <pre className="email-preview-body">{preview.body}</pre>
          {preview.draftUrl && (
            <a href={preview.draftUrl} target="_blank" rel="noopener noreferrer">
              Open draft in Gmail ↗
            </a>
          )}
          {preview.sentMessageId && <small role="status">Sent via Gmail</small>}
        </div>
      )}
    </div>
  );
}

function EmailTeachControls({
  item,
  feedback,
}: {
  item: InboxItem;
  feedback: (text: string) => void;
}) {
  const senderEmail = extractSenderEmail(item.emailMeta?.sender);
  const memoryQuery = useQuery({
    queryKey: memoryKey,
    enabled: item.status === "rejected" && Boolean(senderEmail),
    queryFn: async () => (await api.GET("/api/agents/memory")).data!,
  });
  const mute = useMutation({
    mutationFn: (sender: string) =>
      api.POST("/api/agents/memory/email-playbook/muted", { body: { sender } }),
    onSuccess: (_, sender) => {
      feedback(`Muted emails from ${sender}.`);
      return queryClient.invalidateQueries({ queryKey: memoryKey });
    },
  });
  const digestRule = useMutation({
    mutationFn: (sender: string) =>
      api.POST("/api/agents/memory/email-playbook/rules", {
        body: {
          label: `Digest ${sender}`,
          match: { senders: [sender] },
          action: "digest",
        },
      }),
    onSuccess: (_, sender) => {
      feedback(`Saved digest rule for ${sender}.`);
      return queryClient.invalidateQueries({ queryKey: memoryKey });
    },
  });
  const dismissSuggestion = useMutation({
    mutationFn: (sender: string) =>
      api.POST("/api/agents/memory/email-playbook/suggestions/dismiss", { body: { sender } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: memoryKey }),
  });

  const suggestion =
    item.status === "rejected" && senderEmail
      ? memoryQuery.data?.emailPlaybook.suggestedMutes?.find((s) => s.sender === senderEmail)
      : undefined;
  const busy = mute.isPending || digestRule.isPending || dismissSuggestion.isPending;
  const error = mute.error ?? digestRule.error ?? dismissSuggestion.error;

  function openCustomRuleInMain() {
    selectChat("me");
    setDraft(
      "me",
      senderEmail
        ? `For incoming email from ${senderEmail}, `
        : item.emailMeta?.subject
          ? `For incoming email about “${item.emailMeta.subject}”, `
          : "For incoming email, ",
    );
    openAgents({ page: "main", compose: true });
  }

  return (
    <div className="email-teach-controls">
      {suggestion && (
        <div className="email-learning-prompt" role="status">
          <span>
            You’ve dismissed {suggestion.dismissals} emails from <strong>{suggestion.sender}</strong>. Mute this sender in Memory?
          </span>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => mute.mutate(suggestion.sender)}>
              Mute sender
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => dismissSuggestion.mutate(suggestion.sender)}
            >
              Not now
            </button>
          </div>
        </div>
      )}
      <details className="teach-email-menu">
        <summary>Teach 2do…</summary>
        <div className="actions">
          {senderEmail && (
            <>
              <button type="button" disabled={busy} onClick={() => mute.mutate(senderEmail)}>
                Always ignore {senderEmail}
              </button>
              <button type="button" disabled={busy} onClick={() => digestRule.mutate(senderEmail)}>
                Digest {senderEmail} instead
              </button>
            </>
          )}
          <button type="button" disabled={busy} onClick={openCustomRuleInMain}>
            Create custom rule in Main…
          </button>
        </div>
      </details>
      {error && <small role="alert">{error.message}</small>}
    </div>
  );
}

export function InboxCard({
  item,
  detailed = false,
  inChat = false,
  compact = false,
  requestedAction,
}: {
  item: InboxItem;
  detailed?: boolean;
  inChat?: boolean;
  compact?: boolean;
  requestedAction?: RequestedInboxAction;
}) {
  const [open, setExpanded] = useState<boolean>();
  const expanded = open ?? (compact ? item.status === "pending" : detailed || inChat);
  const [receipt, setReceipt] = useState("");
  const mark = useMutation({
    mutationFn: (body: { read?: boolean; archived?: boolean }) => markItem(item.id, body),
  });
  const sourceLink = gmailSourceLink(item.source);
  const pending = item.status === "pending";
  const error = mark.error;
  function toggle() {
    if (!expanded && !item.read) mark.mutate({ read: true });
    setExpanded(!expanded);
  }
  const discussion = useOpenProposalComment();
  function discuss() {
    if (item.kind === "proposal" && item.source !== "device") { discussion.mutate({itemId:item.id,title:item.title}); return; }
    const id = item.conversation ?? "me";
    selectChat(id);
    setDraft(id, "About “" + item.title + "” (" + item.id + "): ");
  }
  return (
    <article data-item-id={item.id} data-provider-request={item.elicitation ? true : undefined} className="proposal-card inbox-card" data-unread={!item.read}>
      <header>
        <button
          className="inbox-card-toggle"
          type="button"
          aria-expanded={expanded}
          onClick={toggle}
        >
          {item.elicitation?.provider === "Google Gmail" && <Mail size={15} aria-hidden="true" />}{" "}
          {compact && !expanded ? item.title : receiptHeading(item)}
        </button>
        <small className="receipt-status">
          {item.status === "applied" && <Check size={13} aria-hidden="true" />}
          {pending
            ? item.kind === "question"
              ? "Question"
              : "For approval"
            : item.kind === "notification"
              ? "Update"
              : item.status}
        </small>
        <ReceiptMenu
          item={item}
          busy={mark.isPending}
          onMark={mark.mutate}
          onDiscuss={(!inChat || item.kind === "proposal" && item.source !== "device") ? discuss : undefined}
        />
      </header>
      {expanded && (
        <>
          {item.body &&
            item.body !== "Requested planner changes" &&
            (!item.elicitation || item.body !== item.elicitation.message) && (
              <p className="receipt-reason">{item.body}</p>
            )}
          {(sourceLink || item.emailMeta) && (
            <div className="email-card-context">
              {item.emailMeta?.sender && <small>From {item.emailMeta.sender}</small>}
              {item.emailMeta?.subject && <small>Subject: {item.emailMeta.subject}</small>}
              {sourceLink && (
                <a href={sourceLink} target="_blank" rel="noopener noreferrer">
                  Open source email in Gmail
                </a>
              )}
            </div>
          )}
          {requestedAction && (
            <p role="status">
              {
                {
                  read: "Mark this item as read?",
                  unread: "Mark this item as unread?",
                  archive: "Archive this item?",
                  undoTime: "Restore the previous time?",
                }[requestedAction]
              }
            </p>
          )}
          {item.emailPreview && (
            <EmailPreviewCard
              key={item.id + ":" + item.version + ":" + item.status}
              item={item}
              feedback={setReceipt}
            />
          )}
          {item.changes.length > 0 && !item.emailPreview && <SavedProposalChanges item={item} />}
          {item.answer && !item.nextItemId && (item.elicitation
            ? <p className="provider-outcome">{item.answer}</p>
            : <p>Your answer · {item.answer}</p>)}
          {pending && !item.emailPreview && (
            <DecisionControls
              key={item.id + ":" + item.version}
              item={item}
              feedback={setReceipt}
            />
          )}
          {item.nextItemId && (
            <ProviderFollowUp id={item.nextItemId} provider={item.elicitation?.provider ?? "The provider"} />
          )}
          {item.replacementId && (
            <button
              type="button"
              onClick={() => openAgents({ page: "item", id: item.replacementId })}
            >
              View revised proposal
            </button>
          )}
          <div className="actions inbox-item-actions">
            <OutcomeActions item={item} feedback={setReceipt} />
            {requestedAction === "archive" && !pending && !item.archived && (
              <button disabled={mark.isPending} onClick={() => mark.mutate({ archived: true })}>
                Archive
              </button>
            )}
            {(requestedAction === "read" || requestedAction === "unread") &&
              item.read !== (requestedAction === "read") && (
                <button disabled={mark.isPending} onClick={() => mark.mutate({ read: !item.read })}>
                  {item.read ? "Mark unread" : "Mark read"}
                </button>
              )}
          </div>
          {(sourceLink || item.emailMeta) && (
            <EmailTeachControls item={item} feedback={setReceipt} />
          )}
        </>
      )}
      {error && <p role="alert">{error.message}</p>}
      {discussion.error && <p role="alert">{discussion.error.message}</p>}
      {receipt && <p role="status">{receipt}</p>}
    </article>
  );
}

export function InboxCardById({
  id,
  inChat,
  compact,
  requestedAction,
}: {
  id: string;
  inChat?: boolean;
  compact?: boolean;
  requestedAction?: RequestedInboxAction;
}) {
  const card = useContext(ConversationInbox).get(id);
  if (card?.error)
    return (
      <p role="alert">
        {card.error}{" "}
        <button type="button" onClick={card.retry}>
          Retry
        </button>
      </p>
    );
  if (!card?.item) return <p role="status">Loading inbox item…</p>;
  return <InboxCard item={card.item} inChat={inChat} compact={compact} requestedAction={requestedAction} detailed />;
}
