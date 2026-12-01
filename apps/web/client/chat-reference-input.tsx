import { useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type Ref } from "react";
import { flushSync } from "react-dom";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, CalendarDays, CalendarClock, CheckSquare, Flag, MessageCircle, MessagesSquare, Target } from "lucide-react";
import type { SideChat } from "@2do/api/chats";
import { agentsHref, chatLocation } from "./agents-navigation.ts";
import { api } from "./query.ts";
import { planQuery } from "./use-plan.ts";
import { plannerGoalsQuery } from "./planner-goal-query.ts";
import { useSearchTerm } from "./use-search-term.ts";
import {
  daySuggestions, insertMention, matchingSuggestions, mentionAt, mentionKey, plannerSuggestions, rebaseMentions, sideChatFolder, sideChatSuggestions,
  type Mention, type Suggestion,
} from "./chat-mentions.ts";

const icons = { task: CheckSquare, event: CalendarClock, deadline: Flag, day: CalendarDays, chat: MessageCircle, goal: Target, message: MessagesSquare };
const noMentions: Mention[] = [];
const limit = 2000;

export type ChatInputHandle = { focus: (options?: FocusOptions) => void; openReferences: () => void };

type ChatListing = Pick<UseQueryResult<SideChat[]>, "data" | "isLoading" | "error">;
const noChats: SideChat[] = [];

function useMentionHistory(query: string | undefined, sideChatsOnly: boolean) {
  const term = useSearchTerm(query ?? "");
  const lookup = (term?.length ?? 0) >= 2;
  const history = useQuery({
    queryKey: ["planner", "mention-history", sideChatsOnly ? "active-sides" : "all", term],
    enabled: lookup,
    queryFn: async ({ signal }) => {
      const scopes = sideChatsOnly ? ["active-sides"] : ["me", "active-sides"];
      const pages = await Promise.all(scopes.map(async chat => {
        const { data, response } = await api.GET("/api/agents/context", { params: { query: { chat, q: term! } }, signal });
        return { matches: data ?? [], indexing: response.headers.get("X-2do-Indexing") === "true" };
      }));
      return { matches: pages.flatMap(p => p.matches), indexing: pages.some(p => p.indexing) };
    },
    refetchInterval: q => q.state.data?.indexing ? 2500 : false,
  });
  return {
    data: history.data,
    error: lookup && history.error,
    searching: term === null || (lookup && (history.isFetching || history.data?.indexing)),
  };
}

function useSuggestions(query: string | undefined, listing: ChatListing, sideChatsOnly: boolean) {
  const chats = listing.data ?? noChats;
  const open = query !== undefined && !sideChatsOnly;
  const plan = useQuery({ ...planQuery, enabled: open });
  const goals = useQuery({ ...plannerGoalsQuery, enabled: open });
  const history = useMentionHistory(query, sideChatsOnly);
  const planner = useMemo(() => open ? plannerSuggestions(plan.data?.tasks ?? [], chats, goals.data ?? []) : [],
    [open, plan.data, chats, goals.data]);
  const options = useMemo(() => {
    if (query === undefined) return [];
    if (sideChatsOnly) return sideChatSuggestions(chats, query, history.data?.matches ?? []);
    const matches = matchingSuggestions(query, daySuggestions(new Date(), query), planner);
    for (const m of history.data?.matches ?? []) {
      const excerpt = m.excerpt.replace(/\s+/g, " ").trim();
      matches.push({
        kind: "message", id: m.messageId, label: excerpt.length > 60 ? excerpt.slice(0, 59) + "…" : excerpt,
        detail: m.title, source: { chat: m.chat, generation: m.generation, excerpt: m.excerpt },
      });
    }
    return matches;
  }, [query, planner, history.data, sideChatsOnly, chats]);
  const searching = listing.isLoading || plan.isLoading || goals.isLoading || history.searching;
  const error = listing.error || (open && (plan.error || goals.error)) || history.error;
  return { options, searching, error };
}

function ReferenceMenu({ listId, index, suggestions, sourceHref, sizeError, back, setHighlight, choose }: {
  listId: string;
  index: number;
  suggestions: ReturnType<typeof useSuggestions>;
  sourceHref?: string;
  sizeError: boolean;
  back?: () => void;
  setHighlight: (key: string) => void;
  choose: (option: Suggestion) => void;
}) {
  const { options, searching, error } = suggestions;
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, options]);

  return <div className="chat-reference-menu">
      {back && <div className="chat-reference-directory">
        <button type="button" aria-label="Back to references" onMouseDown={e => e.preventDefault()} onClick={back}><ChevronLeft size={16}/></button>
        <span>Active side chats</span><small>Type to search</small>
      </div>}
      <div ref={list} id={listId} role="listbox" aria-label={back ? "Active side chats" : "References"}>
        {options.map((option, i) => {
          const Icon = icons[option.kind];
          return <button key={mentionKey(option)} type="button" role="option" tabIndex={-1}
            id={listId + "-" + i} aria-selected={index === i}
            onPointerMove={e => { if (e.pointerType === "mouse" && i !== index) setHighlight(mentionKey(option)); }}
            onMouseDown={e => e.preventDefault()} onClick={() => choose(option)}>
            <Icon size={16} aria-hidden="true" />
            <span className="chat-reference-copy"><strong>{option.label}</strong>{option.detail && <small>{option.detail}</small>}</span>
            {option === sideChatFolder ? <ChevronRight size={15} aria-hidden="true" /> : <span className="chat-reference-kind">{option.kind}</span>}
          </button>;
        })}
      </div>
      {sourceHref && <a className="chat-reference-source" href={sourceHref} target="_blank" rel="noopener noreferrer"
        onMouseDown={e => e.preventDefault()}>Open source message ↗</a>}
      {sizeError && <small role="status">Shorten the message to fit this reference within 2,000 characters.</small>}
      {error && <small role="status">Some references couldn’t load. {error.message}</small>}
      {!options.length && !error && <small role="status">{searching ? "Searching…" : back ? "No matching active conversations" : "No matching references"}</small>}
    </div>;
}

type Props = Pick<ComponentProps<"textarea">, "placeholder" | "aria-label" | "readOnly" | "rows"> & {
  ref: Ref<ChatInputHandle>;
  draft: string;
  mentions?: Mention[];
  chats: ChatListing;
  edit: (text: string, mentions: Mention[], picked?: boolean) => void;
};

export function ChatReferenceInput({ ref, draft, mentions = noMentions, chats, edit, ...props }: Props) {
  const input = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [caret, setCaret] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState<number>();
  const [sizeError, setSizeError] = useState(false);
  const [directory, setDirectory] = useState<{ start: number; previous: string }>();
  const [highlight, setHighlight] = useState<string>();
  const range = caret !== null && !props.readOnly ? mentionAt(draft, caret, mentions) : undefined;
  const active = range && range.start !== dismissed ? range : undefined;
  const browsing = !!directory && directory.start === active?.start;
  const suggestions = useSuggestions(active?.query, chats, browsing);
  const { options } = suggestions;
  const index = Math.max(0, highlight ? options.findIndex(o => mentionKey(o) === highlight) : 0);
  const selected = options[index];
  const source = selected?.source;
  const sourceHref = source && agentsHref(chatLocation(source.chat, { message: selected.id, generation: source.generation }));
  const optionId = (i: number) => listId + "-" + i;

  function focusAt(position: number) {
    const el = input.current!;
    el.focus({ preventScroll: true });
    el.setSelectionRange(position, position);
  }
  useImperativeHandle(ref, () => ({
    focus: opts => input.current?.focus(opts),
    openReferences() {
      const el = input.current;
      if (!el || el.readOnly) return;
      const start = el.selectionStart, end = el.selectionEnd;
      const existing = start === end && mentionAt(draft, start, mentions);
      const prefix = start && !/\s/.test(draft[start - 1]) ? " @" : "@";
      const next = existing ? draft : draft.slice(0, start) + prefix + draft.slice(end);
      if (next.length > limit) return;
      const pos = existing ? start : start + prefix.length;
      flushSync(() => {
        if (!existing) edit(next, rebaseMentions(draft, next, pos, mentions));
        setCaret(pos);
        setDismissed(undefined);
        setHighlight(undefined);
      });
      focusAt(pos);
    },
  }));
  function changeDirectory(enter: boolean) {
    if (!active) return;
    const query = enter ? "" : directory?.previous ?? "";
    const pos = active.start + 1 + query.length;
    const next = draft.slice(0, active.start + 1) + query + draft.slice(active.end);
    flushSync(() => {
      edit(next, rebaseMentions(draft, next, pos, mentions));
      setDirectory(enter ? { start: active.start, previous: active.query } : undefined);
      setHighlight(undefined);
      setCaret(pos);
      setSizeError(false);
    });
    focusAt(pos);
  }
  function choose(option: Suggestion) {
    if (!active) return;
    if (option === sideChatFolder) { changeDirectory(true); return; }
    const next = insertMention(draft, mentions, active, option);
    if (next.text.length > limit) { setSizeError(true); return; }
    flushSync(() => {
      edit(next.text, next.mentions, true);
      setCaret(null);
      setDirectory(undefined);
      setHighlight(undefined);
    });
    focusAt(next.caret);
  }

  return <>
    {active && <ReferenceMenu listId={listId} index={index} suggestions={suggestions} sourceHref={sourceHref}
      sizeError={sizeError} back={browsing ? () => changeDirectory(false) : undefined} setHighlight={setHighlight} choose={choose} />}
    <textarea {...props} ref={input} value={draft} maxLength={limit}
      aria-autocomplete="list" aria-haspopup="listbox" aria-controls={active ? listId : undefined}
      aria-activedescendant={active && options.length ? optionId(index) : undefined}
      onBlur={() => { setCaret(null); setDirectory(undefined); }}
      onSelect={e => {
        const el = e.currentTarget;
        const pos = el.selectionStart === el.selectionEnd ? el.selectionStart : null;
        setCaret(previous => previous === null ? null : pos);
      }}
      onChange={e => {
        const { value, selectionStart: pos } = e.currentTarget;
        const next = rebaseMentions(draft, value, pos, mentions);
        edit(value, next);
        setSizeError(false);
        setCaret(pos);
        setHighlight(undefined);
        if (dismissed !== undefined && mentionAt(value, pos, next)?.start !== dismissed) setDismissed(undefined);
      }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (active && e.altKey && e.key === "Enter" && sourceHref) {
          e.preventDefault();
          window.open(sourceHref, "_blank", "noopener,noreferrer");
          return;
        }
        if (active && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
          if (browsing && (e.key === "Escape" || (e.key === "Backspace" && !active.query))) {
            e.preventDefault();
            e.stopPropagation();
            changeDirectory(false);
            return;
          }
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setDismissed(active.start);
            return;
          }
          if (options.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setHighlight(mentionKey(options[(index + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length]));
            return;
          }
          if (e.key === "Enter" || (e.key === "Tab" && options.length)) {
            e.preventDefault();
            if (!e.repeat && options[index]) choose(options[index]);
            else if (!options.length && !browsing) setDismissed(active.start);
            return;
          }
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          if (!e.repeat) e.currentTarget.form?.requestSubmit();
        }
      }}
    />
  </>;
}
