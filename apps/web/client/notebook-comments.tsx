import * as Menu from "@radix-ui/react-dropdown-menu";
import { useQueries } from "@tanstack/react-query";
import { MessageSquare } from "lucide-react";
import { createContext, useContext, useRef, type ReactNode } from "react";
import { commentMarkers, type CommentMarker } from "@2do/api/chats";
import { useOpenProposalComment, selectChat, startTaskComment } from "./chats.ts";
import { notebookCommentsKey } from "./agent-inbox-api.ts";
import { api } from "./query.ts";
import "./notebook-comments.css";

const Markers = createContext<Map<string, CommentMarker[]> | undefined>(undefined);
export function NotebookComments({
  targets,
  children,
}: {
  targets: string[];
  children: ReactNode;
}) {
  const ids = [...new Set(targets)].sort();
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += 128) batches.push(ids.slice(i, i + 128));
  const { byTarget, failed } = useQueries({
    queries: batches.map((batch) => ({
      queryKey: [...notebookCommentsKey, batch],
      refetchInterval: 30_000,
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        commentMarkers.parse(
          (await api.POST("/api/notebook-comments", { body: { targets: batch }, signal })).data,
        ),
    })),
    combine: combineMarkers,
  });
  return (
    <Markers.Provider value={byTarget}>
      {children}
      {failed.length > 0 && (
        <p role="status">
          Comments unavailable.{" "}
          <button type="button" onClick={() => failed.forEach((q) => void q.refetch())}>
            Retry
          </button>
        </p>
      )}
    </Markers.Provider>
  );
}
function combineMarkers(
  results: { data?: CommentMarker[]; isError: boolean; refetch: () => Promise<unknown> }[],
) {
  const map = new Map<string, CommentMarker[]>();
  for (const result of results)
    for (const marker of result.data ?? []) {
      const list = map.get(marker.target) ?? [];
      list.push(marker);
      map.set(marker.target, list);
    }
  return { byTarget: map, failed: results.filter((q) => q.isError) };
}
type Props = {
  target: string;
  label: string;
  otherTargets?: string[];
  task?: boolean;
  prompt?: string;
};
function commentsAt(markers: Map<string, CommentMarker[]>, targets: string[]) {
  const unique = new Map<string, CommentMarker>();
  for (const anchor of targets)
    for (const item of markers.get(anchor) ?? []) {
      const key = item.chatId ?? item.itemId!;
      unique.set(key, item);
    }
  return [...unique.values()];
}
export function CommentMarkerButton(props: Props) {
  const markers = useContext(Markers);
  if (!markers) return null;
  const entries = commentsAt(markers, [props.target, ...(props.otherTargets ?? [])]);
  if (entries.length) return <MarkerMenu {...props} entries={entries} />;
  if (!props.task) return null;
  const name = "Reply about " + props.label;
  return (
    <span className="notebook-comment" data-active={!!props.prompt || undefined}>
      <button
        type="button"
        className="comment-marker"
        aria-label={name}
        title={props.prompt ?? name}
        onClick={(event) => startTaskComment(props.target, props.label, event.currentTarget)}
      >
        <MessageSquare size={14} aria-hidden="true" />
        {props.prompt && "Add details"}
      </button>
    </span>
  );
}
function MarkerMenu({ target, label, task, entries }: Props & { entries: CommentMarker[] }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const open = useOpenProposalComment();
  function select(entry: CommentMarker) {
    if (entry.chatId) selectChat(entry.chatId, trigger.current);
    else if (entry.itemId)
      open.mutate({ itemId: entry.itemId, title: entry.title, origin: trigger.current });
  }
  const name = "Comments on " + label;
  return (
    <span className="notebook-comment" data-active>
      <Menu.Root modal={false}>
        <Menu.Trigger
          ref={trigger}
          className="comment-marker"
          aria-label={name}
          title={name}
          disabled={open.isPending}
        >
          <MessageSquare size={14} aria-hidden="true" />
          {entries.length}
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            className="property-menu notebook-comment-menu"
            sideOffset={4}
            aria-label={name}
          >
            {entries.map((entry) => (
              <Menu.Item key={entry.chatId ?? entry.itemId} onSelect={() => select(entry)}>
                {entry.title}
              </Menu.Item>
            ))}
            {task && (
              <Menu.Item onSelect={() => startTaskComment(target, label, trigger.current)}>
                New comment
              </Menu.Item>
            )}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      {open.error && <small role="alert">{open.error.message}</small>}
    </span>
  );
}
