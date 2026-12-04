import { useSearchTerm } from "./use-search-term.ts";
import { useState } from "react";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { GitBranch, Search } from "lucide-react";
import type { FlueConversationMessage } from "@flue/sdk";
import { api, queryClient } from "./query.ts";
import { inboxKey } from "./agent-inbox-api.ts";
import { Modal } from "./modal.tsx";
import { chatLocation, openAgents } from "./agents-navigation.ts";
import { chatsQuery, registerDraftChat } from "./chats.ts";

import { cleanMessage } from "./chat-admission.ts";

export function BranchDialog({
  message,
  previous,
  close,
}: {
  message: FlueConversationMessage;
  previous?: FlueConversationMessage;
  close: () => void;
}) {
  const source = cleanMessage(
    message.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n"),
  ).slice(0, 4000);
  const exchange = previous
    ? [
        cleanMessage(previous.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n")),
        source,
      ]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 4000)
    : source;
  const [id] = useState(() => crypto.randomUUID()),
    [title, setTitle] = useState(() => source.slice(0, 70)),
    [excerpt, setExcerpt] = useState(exchange);
  const [copyStatus, setCopyStatus] = useState("");
  const branch = useMutation({
    mutationFn: async () =>
      api.POST("/api/chats/branch", { body: { id, title, excerpt, messageId: message.id } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: chatsQuery.queryKey });
      close();
      openAgents(chatLocation(id));
    },
  });
  return (
    <Modal title="Continue in side chat" close={close}>
      <form
        className="editor agent-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          branch.mutate();
        }}
      >
        <label>
          Objective
          <input
            required
            maxLength={100}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          Starting context
          <textarea
            required
            maxLength={4000}
            rows={5}
            value={excerpt}
            onChange={(e) => setExcerpt(e.target.value)}
          />
        </label>
        <div className="actions">
          <button type="button" onClick={() => setExcerpt(exchange)}>
            Rebuild from exchange
          </button>
          <button
            type="button"
            onClick={() => {
              if (!navigator.clipboard?.writeText) {
                setCopyStatus("Select the starting context to copy it.");
                return;
              }
              void navigator.clipboard
                .writeText(excerpt)
                .then(() => setCopyStatus("Copied"))
                .catch(() => setCopyStatus("Select the starting context to copy it."));
            }}
          >
            Copy context
          </button>
          <small role="status">{copyStatus}</small>
        </div>
        {branch.isError && <small role="alert">{branch.error.message}</small>}
        <button type="submit" className="primary" disabled={branch.isPending || !title.trim() || !excerpt.trim()}>
          <GitBranch size={14} /> Create side chat
        </button>
      </form>
    </Modal>
  );
}

export function WorkspaceItemPicker({ chat, close }: { chat: string; close: () => void }) {
  const [q, setQ] = useState("");
  const search = useSearchTerm(q);
  const items = useInfiniteQuery({
    queryKey: ["planner", "inbox", "proposal-picker", search],
    enabled: search !== null,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ signal, pageParam }) =>
      (
        await api.GET("/api/agent/inbox", {
          params: { query: { view: "action", kind: "proposal", q: search || undefined, cursor: pageParam } },
          signal,
        })
      ).data!,
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });
  const rows = items.data?.pages.flatMap((p) => p.items) ?? [];
  const link = useMutation({
    mutationFn: async (itemId: string) => {
      await registerDraftChat(chat, rows.find((i) => i.id === itemId)?.title ?? "Workspace review");
      await api.PUT("/api/chats/{id}/items/{itemId}", { params: { path: { id: chat, itemId } } });
      return itemId;
    },
    onSuccess: async (item) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [...inboxKey, "conversation", chat] }),
        queryClient.invalidateQueries({ queryKey: ["planner", "activity"] }),
        queryClient.invalidateQueries({ queryKey: chatsQuery.queryKey }),
      ]);
      close();
      openAgents(chatLocation(chat, { item }));
    },
  });
  return (
    <Modal title="Link a workspace proposal" close={close}>
      <div className="editor agent-dialog">
        <label>
          Find a proposal
          <input
            type="search"
            placeholder="Search active proposals…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        {items.isPending && <small>Searching…</small>}
        {(items.error || link.error) && <p role="alert">{(items.error || link.error)?.message}</p>}
        {rows.map((item) => (
          <button
            className="workspace-picker-row"
            key={item.id}
            disabled={link.isPending}
            onClick={() => link.mutate(item.id)}
          >
            <Search size={14} />
            {item.title}
          </button>
        ))}
        {items.hasNextPage && (
          <button disabled={items.isFetchingNextPage} onClick={() => void items.fetchNextPage()}>
            Load more
          </button>
        )}
        {items.data && !rows.length && <p>No matching active proposals.</p>}
      </div>
    </Modal>
  );
}
