import { QuickChatActions, RetrievedSources } from "./chat-actions.tsx";
import type { WorkspaceEvent } from "@2do/api/agents-workspace";
import { agentsHref, chatLocation, openAgents, type AgentLocation } from "./agents-navigation.ts";
import { cleanMessage } from "./chat-admission.ts";
import type { OutgoingMessage } from "./chats.ts";
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { FlueConversationMessage, FlueConversationPart } from "@flue/sdk";
import { InboxCardById } from "./review-inbox.tsx";
import { toolInboxItem } from "./agent-inbox-api.ts";
import { resolveDeviceChange, useDeviceErrors, useDeviceReceipts } from "./agent-workspace.ts";
import {
  ArrowDown,
  Check,
  CircleAlert,
  Wrench,
  GitBranch,
  CornerUpLeft,
  Sparkles,
} from "lucide-react";

const clockTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const calendarDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function chatDate(date: Date) {
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  today.setDate(today.getDate() - 1);
  return date.toDateString() === today.toDateString() ? "Yesterday" : calendarDate.format(date);
}

function OutgoingContent({ text, image, name }: { text: string; image?: string; name?: string }) {
  const src = image && "/api/images/" + image;
  return <>
    {src && <a className="quick-image" href={src} target="_blank" rel="noopener noreferrer" aria-label="Open attached image">
      <img src={src} alt={name ?? "Attached notebook image"} loading="lazy" decoding="async" />
    </a>}
    {(!src || text !== "Use this attached image.") && <p>{text}</p>}
  </>;
}

function SavedOutgoingContent({ message }: { message: FlueConversationMessage }) {
  const text = message.parts.flatMap(part => part.type === "text" ? [part.text] : []).join("");
  // The upload ID is the last entry in the owner-scoped planner context saved by sendChat.
  const context = text.split("\n\n[Planner context: ").at(1);
  const image = context?.match(/(?:^| · )Attached notebook image ([a-f0-9]{64})\]$/)?.[1];
  return <OutgoingContent text={cleanMessage(text)} image={image} />;
}

function PendingMessage({ outgoing, messages }: { outgoing: OutgoingMessage; messages: FlueConversationMessage[] }) {
  const after = outgoing.after ? messages.findIndex(m => m.id === outgoing.after) : -1;
  const echoed = outgoing.submissionId
    ? messages.some(m => m.role === "user" && m.submissionId === outgoing.submissionId)
    : messages.some((m, index) => index > after && m.role === "user" &&
      m.parts.some(p => p.type === "text" && cleanMessage(p.text) === outgoing.text));
  if (echoed) return null;
  return (
    <article className="chat-message" data-role="user" data-pending aria-label="Your outgoing message" title={clockTime.format(new Date(outgoing.timestamp))}>
      <OutgoingContent text={outgoing.text} image={outgoing.attachment?.id} name={outgoing.attachment?.name} />
      <small className="quick-send-status" role="status">{outgoing.submissionId ? "Sent" : "Sending…"}</small>
    </article>
  );
}

// Only the appended delta fades in. Already readable text stays at full opacity.
function LiveText({ text }: { text: string }) {
  const [chunk, setChunk] = useState({ text, prefix: "" });
  if (chunk.text !== text) {
    setChunk({ text, prefix: text.startsWith(chunk.text) ? chunk.text : "" });
  }
  return (
    <>
      {chunk.prefix}
      <span key={chunk.prefix.length} className="chat-delta">
        {text.slice(chunk.prefix.length)}
      </span>
      <i className="chat-cursor" aria-hidden="true" />
    </>
  );
}

function ToolActivity({
  part,
  deviceItem,
  compact = false,
}: {
  compact?: boolean;
  deviceItem?: string;
  part: Extract<FlueConversationPart, { type: "dynamic-tool" }>;
}) {
  const receipt = useDeviceReceipts((state) => state.receipts[part.toolCallId]);
  const error = useDeviceErrors((state) => state.errors[part.toolCallId]);
  const itemId = toolInboxItem(part) ?? deviceItem;
  if (itemId) return <InboxCardById id={itemId} inChat compact={compact} />;
  if (compact && receipt?.status !== "waiting") return null;
  if (receipt)
    return (
      <div className="proposal-card">
        <strong>{receipt.label}</strong>
        {receipt.changes?.map((change) => (
          <div key={change.field}>
            {change.field} · {change.before} → {change.after}
          </div>
        ))}
        {error && <p role="alert">{error}</p>}
        {receipt.status === "waiting" && (
          <div className="actions">
            <button type="button" onClick={() => void resolveDeviceChange(part.toolCallId, true)}>
              Apply on this device
            </button>
            <button type="button" onClick={() => void resolveDeviceChange(part.toolCallId, false)}>
              Decline
            </button>
          </div>
        )}
      </div>
    );
  if (part.state === "output-available" && part.toolName.endsWith("searchConversationContext"))
    return <RetrievedSources output={part.output} />;

  return <ToolStatus part={part} />;
}

function ToolStatus({ part }: { part: Extract<FlueConversationPart, { type: "dynamic-tool" }> }) {
  const label = part.toolName
    .replace(/^mcp__.+?__/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase();
  const failed = part.state === "output-error";
  const pending = part.state === "input-available";
  const Icon = failed ? CircleAlert : pending ? Wrench : Check;
  return (
    <span className="chat-tool" data-state={part.state} title={part.toolName}>
      <Icon size={12} />
      <span>{label}</span>
      <span>
        {failed
          ? "Failed"
          : pending
            ? "Running"
            : part.toolName === "showWorkspace"
              ? "Requested"
              : "Done"}
      </span>
    </span>
  );
}

function WorkspaceOperations({ operations }: { operations: Extract<FlueConversationPart, { type: "dynamic-tool" }>[] }) {
  return (
    <details className="operation-group">
      <summary><Wrench size={13} />{operations.length} {operations.length === 1 ? "operation" : "operations"}</summary>
      {operations.map(part => <ToolActivity key={part.toolCallId} part={part} />)}
    </details>
  );
}

function Message({
  message,
  settled,
  branch,
  devices,
  compact,
  joined,
}: {
  devices: Map<string, string>;
  message: FlueConversationMessage;
  settled: boolean;
  branch?: (message: FlueConversationMessage) => void;
  compact: boolean;
  joined: boolean;
}) {
  const parts = message.parts;
  const userBubble = compact && message.role === "user";
  const calls = parts.filter(p => p.type === "dynamic-tool");
  const operations = compact ? [] : calls.filter(p => !toolInboxItem(p) && p.toolName !== "showWorkspace");
  const author = message.role === "user" ? "You" : "Assistant";
  const time = message.timestamp && clockTime.format(new Date(message.timestamp));
  return (
    <article className="chat-message" data-message-id={message.id} data-role={message.role}
      data-joined={joined || undefined} aria-label={compact ? [author, time].filter(Boolean).join(", ") : undefined}
      title={compact ? time : undefined}>
      {!compact && <div className="timeline-byline">
        <span className="chat-author">{author}</span>
        {message.timestamp && (
          <time dateTime={message.timestamp}>{time}</time>
        )}
      </div>}
      {userBubble && <SavedOutgoingContent message={message} />}
      {parts.map((part, i) => {
        if (part.type === "dynamic-tool") {
          const item = toolInboxItem(part) ?? devices.get(part.toolCallId);
          if (item || part.toolName === "showWorkspace")
            return <ToolActivity key={part.toolCallId} part={part} deviceItem={item} compact={compact} />;
          if (part !== operations[0]) return null;
          return <WorkspaceOperations key={part.toolCallId} operations={operations} />;
        }
        if (userBubble || part.type !== "text" || !part.text) return null;
        return (
          <p key={i}>
            {message.role === "assistant" && !settled && part.state === "streaming" ? (
              <LiveText text={part.text} />
            ) : message.role === "user" ? (
              cleanMessage(part.text)
            ) : (
              part.text
            )}
          </p>
        );
      })}
      {compact && calls.length > 0 && <QuickChatActions calls={calls} />}
      {branch && parts.some((p) => p.type === "text" && p.text) && (
        <button className="message-branch" type="button" aria-label="Continue in side chat" title="Continue in side chat" onClick={() => branch(message)}>
          <GitBranch size={13} />{!compact && " Continue in side chat"}
        </button>
      )}
    </article>
  );
}

function RelatedConversationLink({ event }: { event: WorkspaceEvent }) {
  const dest =
    event.relatedChat &&
    chatLocation(
      event.relatedChat,
      event.kind === "branch" && event.relatedChat === "me" && event.messageId
        ? { message: event.messageId, generation: event.generation ?? undefined }
        : {},
    );
  if (!dest) return null;
  return (
    <a
      href={agentsHref(dest)}
      onClick={(e) => {
        if (!e.metaKey && !e.ctrlKey) {
          e.preventDefault();
          openAgents(dest);
        }
      }}
    >
      <CornerUpLeft size={13} /> View {event.relatedChat === "me" ? "Main chat" : "conversation"}
    </a>
  );
}
function EventEntry({ event, compact }: { event: WorkspaceEvent; compact: boolean }) {
  return (
    <article className="timeline-event" data-event-id={event.id}>
      <div className="timeline-byline">
        {event.kind === "branch" ? <GitBranch size={16} /> : <Sparkles size={16} />}
        <strong>
          {event.kind === "milestone"
            ? event.chat === "me"
              ? "Update from " + (event.relatedTitle ?? "side chat")
              : "Reported to Main"
            : event.title}
        </strong>
        <time>
          {new Date(event.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
        </time>
      </div>
      {event.kind === "milestone" && <h3>{event.title}</h3>}
      <p>{event.body}</p>
      {event.deliveryStatus && (
        <small className="timeline-delivery">
          {
            (
              {
                queued: "Queued for delivery",
                admitted: "Delivered",
                completed: "Acknowledged",
                failed: "Acknowledgement failed",
                aborted: "Response stopped",
              } as Record<string, string>
            )[event.deliveryStatus]
          }
        </small>
      )}
      <RelatedConversationLink event={event} />
      {event.notebookDay && (
        <a href={"/app/week?date=" + event.notebookDay + "&focus=1"}>View notebook page ↗</a>
      )}
      {event.itemId && <InboxCardById id={event.itemId} inChat compact={compact} />}
    </article>
  );
}

function timelineEntries(
  messages: FlueConversationMessage[],
  events: WorkspaceEvent[],
  settled: Set<string>,
  branch: ((m: FlueConversationMessage) => void) | undefined,
  eventId?: string,
  compact = false,
) {
  const devices = new Map(
    events.flatMap((e) =>
      e.deviceCallId && e.itemId ? [[e.deviceCallId, e.itemId] as const] : [],
    ),
  );
  const shownItems = new Set(
    messages
      .flatMap((m) =>
        m.parts.map(
          (p) =>
            toolInboxItem(p) ?? (p.type === "dynamic-tool" ? devices.get(p.toolCallId) : undefined),
        ),
      )
      .filter(Boolean),
  );
  const extras = events
    .filter((e) => {
      if (e.kind === "milestone" || e.kind === "branch" || (!e.itemId && e.id === eventId))
        return true;
      if (!e.itemId || shownItems.has(e.itemId)) return false;
      shownItems.add(e.itemId);
      return true;
    })
    .reverse();
  const conversationEntries: ReactNode[] = [];
  let previous: FlueConversationMessage | undefined;
  let previousDate: Date | undefined;
  const addEvent = (e: WorkspaceEvent) => {
    previous = undefined;
    conversationEntries.push(
      e.itemId && e.kind !== "milestone" ? (
        <InboxCardById key={e.id} id={e.itemId} inChat compact={compact} />
      ) : (
        <EventEntry key={e.id} event={e} compact={compact} />
      ),
    );
  };
  let next = 0;
  for (const m of messages) {
    while (next < extras.length && m.timestamp && extras[next].at <= m.timestamp)
      addEvent(extras[next++]);
    if (!m.parts.some(p => p.type === "dynamic-tool" || (p.type === "text" && p.text))) continue;
    const date = compact && m.timestamp ? new Date(m.timestamp) : undefined;
    const gap = date && previousDate ? date.getTime() - previousDate.getTime() : Infinity;
    const sameDay = date && previousDate && date.toDateString() === previousDate.toDateString();
    if (date && (!sameDay || gap >= 30 * 60_000))
      conversationEntries.push(<time className="quick-chat-date" key={"time/" + m.id} dateTime={m.timestamp}>
        <strong>{chatDate(date)}</strong> {clockTime.format(date)}
      </time>);
    conversationEntries.push(
      <Message
        key={m.id}
        message={m}
        settled={Boolean(m.submissionId && settled.has(m.submissionId))}
        branch={branch}
        devices={devices}
        compact={compact}
        joined={Boolean(sameDay && previous?.role === m.role && gap >= 0 && gap < 5 * 60_000)}
      />,
    );
    previous = m;
    previousDate = date;
  }
  for (; next < extras.length; next++) addEvent(extras[next]);
  return { conversationEntries, shownItems };
}

function TranscriptStatus({ status, stopped, sidebar, sending }: {
  status?: string; stopped: boolean; sidebar: boolean; sending: boolean;
}) {
  if (!status) return stopped ? <p className="chat-status" role="status">Response stopped.</p> : null;
  if (sending && status === "Sending") return null;
  return (
    <div className="chat-status" role="status">
      <span className="chat-dots" aria-hidden="true"><i /><i /><i /></span>
      <span className={sidebar && status === "Thinking" ? "quick-sr-only" : undefined}>{status}…</span>
    </div>
  );
}

export const ChatTranscript = memo(function ChatTranscript({
  messages,
  settled,
  busy,
  status,
  stopped,
  children,
  route,
  events,
  branch,
  unavailableSource,
  resolvingSource,
  outgoing,
}: {
  messages: FlueConversationMessage[];
  settled: Set<string>;
  busy: boolean;
  status?: string;
  stopped: boolean;
  children: ReactNode;
  route?: AgentLocation;
  events: WorkspaceEvent[];
  unavailableSource?: boolean;
  resolvingSource?: boolean;
  outgoing?: OutgoingMessage;
  chat: string;
  branch?: (m: FlueConversationMessage) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const follow = useRef(!route?.item && !route?.message);
  const anchored = useRef("");
  const anchor = route?.item || (!unavailableSource && route?.message) || route?.event;
  useEffect(() => {
    if (!anchor || resolvingSource) return;
    follow.current = false;
    const selector = route?.item
      ? "[data-item-id]"
      : !unavailableSource && route?.message
        ? "[data-message-id]"
        : "[data-event-id]";
    const key = selector + anchor;
    const container = content.current;
    const focus = () => {
      const el = Array.from(container?.querySelectorAll<HTMLElement>(selector) ?? []).find(
        (el) => el.getAttribute(selector.slice(1, -1)) === anchor,
      );
      if (!el) return false;
      if (anchored.current !== key || !el.hasAttribute("data-target")) {
        el.dataset.target = "";
        el.tabIndex = -1;
        el.scrollIntoView({ block: "center" });
        el.focus({ preventScroll: true });
        anchored.current = key;
      }
      return true;
    };
    const observer = new MutationObserver(() => {
      if (focus()) observer.disconnect();
    });
    if (!focus() && container) observer.observe(container, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      container
        ?.querySelectorAll("[data-target]")
        .forEach((el) => el.removeAttribute("data-target"));
    };
  }, [anchor, route?.item, route?.message, unavailableSource, resolvingSource]);
  const [atBottom, setAtBottom] = useState(true);
  const outgoingKey = outgoing?.key;
  useLayoutEffect(() => {
    if (!outgoingKey) return;
    follow.current = true;
    const viewport = scroller.current;
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [outgoingKey]);
  useEffect(() => {
    const viewport = scroller.current!;
    const observer = new ResizeObserver(() => {
      if (follow.current) viewport.scrollTop = viewport.scrollHeight;
      setAtBottom(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 32);
    });
    observer.observe(content.current!);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);
  const { conversationEntries, shownItems } = timelineEntries(
    messages,
    events,
    settled,
    branch,
    route?.event,
    !route,
  );
  function holdForDisclosure(target: EventTarget | null) {
    if (!route && target instanceof Element && target.closest("summary, .inbox-card-toggle"))
      follow.current = false;
  }
  return (
    <div className="chat-body">
      <div
        className="chat-scroll"
        ref={scroller}
        onPointerDownCapture={event => holdForDisclosure(event.target)}
        onKeyDownCapture={event => {
          if (event.key === "Enter" || event.key === " ") holdForDisclosure(event.target);
        }}
        onScroll={(event) => {
          const viewport = event.currentTarget;
          follow.current = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 32;
          setAtBottom(follow.current);
        }}
      >
        <div className="chat-content" ref={content}>
          {children}
          <div
            role="log"
            aria-label="Messages"
            aria-busy={busy}
            aria-relevant="additions text"
            className="chat-log"
          >
            {conversationEntries}
            {outgoing && <PendingMessage outgoing={outgoing} messages={messages} />}
            {unavailableSource && <small role="status">Original message unavailable.</small>}
            {route?.item && !shownItems.has(route.item) && (
              <InboxCardById id={route.item} inChat requestedAction={route.action} />
            )}
          </div>
          <TranscriptStatus stopped={stopped} status={status} sidebar={!route} sending={Boolean(outgoing)} />
        </div>
      </div>
      {!atBottom && (
        <button
          className="chat-latest"
          type="button"
          onClick={() => {
            follow.current = true;
            const viewport = scroller.current!;
            viewport.scrollTop = viewport.scrollHeight;
          }}
        >
          <ArrowDown size={14} />
          Latest message
        </button>
      )}
    </div>
  );
});
