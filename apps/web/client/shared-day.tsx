import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, createContext, useContext } from "react";
import {
  EditorContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  type NodeViewProps,
  type Editor,
} from "@tiptap/react";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCursor from "@tiptap/extension-collaboration-cursor";
import { clearDocument } from "y-indexeddb";
import { editorExtensions } from "./editor-extensions.ts";
import { SharedDayConnection, type SyncStatus } from "./shared-day-connection.ts";
import { PlannerRequestError, queryClient } from "./query.ts";
import { moveLine } from "./editor-keys.ts";
import "./style.css";
import "./shared-day.css";

type Session = { owner: boolean; viewer: string };
const labels = createContext<{ titles: Record<string, string>; loading: boolean }>({
  titles: {},
  loading: true,
});
const referenceQueryKey = (api: string, viewer: string) =>
  ["shared-day", viewer, api, "references"] as const;
function SharedReference({ node }: NodeViewProps) {
  const { titles, loading } = useContext(labels);
  return (
    <NodeViewWrapper as="div" className="shared-reference" contentEditable={false}>
      {node.type.name === "goalRef" ? "Goal" : node.type.name === "graphRef" ? "Graph" : "Task"} ·{" "}
      {titles[node.attrs.id] ?? (loading ? "Loading reference…" : "Reference unavailable")}
    </NodeViewWrapper>
  );
}
async function request<T>(
  url: string,
  method = "GET",
  body?: unknown,
  viewer?: string,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(url, {
    method,
    signal,
    redirect: "error",
    headers: {
      Accept: "application/json",
      ...(viewer && { "X-Planner-Scope": viewer }),
      ...(body !== undefined && { "Content-Type": "application/json" }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!response.ok)
    throw new PlannerRequestError(
      response.status,
      (await response.json().catch(() => null))?.error ?? "Could not access the shared page.",
    );
  return response.status === 204 ? (undefined as T) : response.json();
}

function Surface({
  connection,
  api,
  session,
  blocked,
}: {
  connection: SharedDayConnection;
  api: string;
  session: Session;
  blocked: boolean;
}) {
  const [refKey, setRefKey] = useState("");
  const collectReferences = ({ editor }: { editor: Editor }) => {
    const ids: string[] = [];
    editor.state.doc.forEach((node) => {
      if (node.type.name.endsWith("Ref")) ids.push(node.attrs.id);
    });
    setRefKey(ids.sort().join(","));
  };
  const editor = useEditor(
    {
      extensions: [
        ...editorExtensions()
          .filter((ext) => ext.name !== "history")
          .map((ext) => {
            if (["taskRef", "graphRef", "goalRef"].includes(ext.name))
              return ext.extend({ addNodeView: () => ReactNodeViewRenderer(SharedReference) });
            if (ext.name === "image")
              return ext.extend({
                renderHTML: ({ HTMLAttributes }) => [
                  "img",
                  {
                    "data-asset": HTMLAttributes.id,
                    src: api + "/image?id=" + encodeURIComponent(HTMLAttributes.id),
                    alt: HTMLAttributes.alt,
                  },
                ],
              });
            return ext;
          }),
        Collaboration.configure({ document: connection.doc, field: "default" }),
        CollaborationCursor.configure({
          provider: connection,
          user: {
            name: session.owner ? "Owner" : "Collaborator",
            color: session.owner ? "#3569b8" : "#9c596e",
          },
          render: (user) => {
            const caret = document.createElement("span"),
              label = document.createElement("span");
            caret.className = "collaboration-cursor__caret";
            label.className = "collaboration-cursor__label";
            label.textContent = user.name === "Owner" ? "Owner" : "Collaborator";
            caret.append(label);
            return caret;
          },
          selectionRender: () => ({ class: "shared-selection" }),
        }),
      ],
      editorProps: {
        attributes: { "aria-label": "Shared notebook", role: "textbox", "aria-multiline": "true" },
      },
      onCreate: collectReferences,
      onUpdate: collectReferences,
    },
    [connection],
  );
  useEffect(() => {
    editor?.setEditable(!blocked);
  }, [editor, blocked]);
  const references = useQuery({
    queryKey: [...referenceQueryKey(api, session.viewer), refKey],
    enabled: Boolean(refKey) && !blocked,
    queryFn: ({ signal }) =>
      request<Record<string, string>>(
        api + "/references",
        "GET",
        undefined,
        session.viewer,
        signal,
      ),
    staleTime: Infinity,
    retry: (_count, error) =>
      !(error instanceof PlannerRequestError) || error.status === 429 || error.status >= 500,
    retryDelay: (attempt) => Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 6)),
  });
  return (
    <labels.Provider value={{ titles: references.data ?? {}, loading: references.isPending }}>
      {references.failureCount > 0 && !references.isError && !blocked && (
        <p>Retrying reference titles…</p>
      )}
      {references.isError && !blocked && (
        <p role="alert">
          Could not load reference titles.{" "}
          <button type="button" onClick={() => void references.refetch()}>
            Retry titles
          </button>
        </p>
      )}
      <div role="toolbar" aria-label="Shared editor tools" className="shared-controls">
        {(["strong", "em", "underline"] as const).map((mark, i) => (
          <button
            key={mark}
            type="button"
            aria-pressed={editor?.isActive(mark) ?? false}
            disabled={blocked}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor?.chain().focus().toggleMark(mark).run()}
          >
            {["Bold", "Italic", "Underline"][i]}
          </button>
        ))}
        {([-1, 1] as const).map((delta) => (
          <button
            key={delta}
            type="button"
            disabled={blocked}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (editor) {
                editor.commands.focus();
                moveLine(editor.view, delta);
              }
            }}
          >
            {delta < 0 ? "Move block up" : "Move block down"}
          </button>
        ))}
      </div>
      <EditorContent editor={editor} />
    </labels.Provider>
  );
}
function EditorRoom({ api, session, day }: { api: string; session: Session; day: string }) {
  const [connection, setConnection] = useState<SharedDayConnection>();
  const [ready, setReady] = useState(false),
    [status, setStatus] = useState<SyncStatus>("Connecting");
  const [error, setError] = useState(""),
    [invitation, setInvitation] = useState(""),
    [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const [backupUnavailable, setBackupUnavailable] = useState(false);
  const draftVersion = useRef(0);
  const draftKey = "shared-task/" + session.viewer + "/" + api;
  const command = useRef<{ id: string; title: string } | null>(null);
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(draftKey) ?? "null");
      if (typeof saved?.id === "string" && typeof saved?.title === "string") {
        command.current = saved;
        setTitle(saved.title);
      }
    } catch {
      /* Storage may be unavailable in private browsing. */
    }
  }, [draftKey]);
  useEffect(() => {
    const key = { queryKey: referenceQueryKey(api, session.viewer) };
    const room = new SharedDayConnection(
      api,
      session.viewer,
      setStatus,
      () => setReady(true),
      setBackupUnavailable,
      () => {
        // A rename can arrive while the very first label request is in flight.
        // Cancel its stale response before fetching the newly committed labels.
        void queryClient.cancelQueries(key).then(() => queryClient.invalidateQueries(key));
      },
    );

    setConnection(room);
    return () => room.destroy();
  }, [api, session.viewer]);
  async function invite() {
    const { token } = await request<{ token: string }>(
      api + "/invite",
      "POST",
      undefined,
      session.viewer,
    );
    const link = new URL(location.pathname, location.origin);
    link.hash = new URLSearchParams({ invite: token }).toString();
    setInvitation(link.href);
    await navigator.clipboard?.writeText(link.href).catch(() => {});
  }
  const rejected = status === "Access or edit rejected";
  return (
    <main className="shared-day">
      <header>
        <a href={"/app/day?date=" + day}>Planner</a>
        <span role="status">{!ready && status === "Saved" ? "Opening offline copy…" : status}</span>
      </header>
      <h1>
        {new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeZone: "UTC" }).format(
          new Date(day + "T12:00:00Z"),
        )}
      </h1>
      {backupUnavailable && (
        <p role="alert">
          Offline backup is unavailable. Keep this tab open until your edits are saved.
        </p>
      )}
      {session.owner && (
        <div className="shared-controls">
          <button onClick={() => void invite().catch((e) => setError(e.message))}>
            Get invitation link
          </button>
          <button
            onClick={() => {
              if (
                window.confirm(
                  "Remove all collaborators from this day and expire its invitation link?",
                )
              )
                void request(api + "/invite", "DELETE", undefined, session.viewer)
                  .then(() => setInvitation(""))
                  .catch((e) => setError(e.message));
            }}
          >
            Revoke access
          </button>
        </div>
      )}
      {invitation && (
        <label>
          Anyone signed in with this link can edit this day and add tasks.
          <input
            readOnly
            value={invitation}
            onFocus={(e) => e.target.select()}
            aria-label="Invitation link"
          />
        </label>
      )}
      {connection && ready && (
        <Surface connection={connection} api={api} session={session} blocked={rejected} />
      )}
      {rejected && (
        <p role="alert">
          This draft could not sync. Copy any unsaved text before reopening.
          <button
            onClick={async () => {
              if (
                window.confirm(
                  "Discard this browser’s cached shared draft and reopen the saved day?",
                )
              ) {
                try {
                  connection?.destroy();
                  await clearDocument("2do-room/" + session.viewer + "/" + api);
                  location.reload();
                } catch (e) {
                  setError(
                    e instanceof Error ? e.message : "Could not reset the cached shared draft.",
                  );
                }
              }
            }}
          >
            Reopen saved day
          </button>
        </p>
      )}
      {ready && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const value = title.trim();
            if (!value || adding) return;
            if (command.current?.title !== value)
              command.current = { id: crypto.randomUUID(), title: value };
            try {
              sessionStorage.setItem(draftKey, JSON.stringify(command.current));
            } catch {
              /* The current tab still retains the command. */
            }
            const submittedVersion = draftVersion.current;
            setAdding(true);
            setError("");
            try {
              await request(api + "/task", "POST", command.current, session.viewer);
              if (draftVersion.current === submittedVersion) setTitle("");
              command.current = null;
              try {
                sessionStorage.removeItem(draftKey);
              } catch {
                /* Replaying the receipt is safe. */
              }
            } catch (e) {
              setError(e instanceof Error ? e.message : "Could not add task.");
            } finally {
              setAdding(false);
            }
          }}
        >
          <input
            aria-label="New task title"
            placeholder="Task title"
            value={title}
            maxLength={240}
            onChange={(e) => {
              draftVersion.current++;
              setTitle(e.target.value);
            }}
          />
          <button disabled={!title.trim() || adding || status !== "Saved"}>Add task to day</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
export default function SharedDay() {
  const [, , , owner, day] = location.pathname.split("/");
  const api = "/api/shared-days/" + owner + "/" + day;
  const [session, setSession] = useState<Session>(),
    [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    async function open() {
      const token = new URLSearchParams(location.hash.slice(1)).get("invite");
      if (token) await request(api + "/join", "POST", { token });
      const result = await request<Session>(api + "/session");
      if (current) {
        if (token) history.replaceState(null, "", location.pathname);
        setSession(result);
      }
    }
    void open().catch((e) => {
      if (current) setError(e.message);
    });
    return () => {
      current = false;
    };
  }, [api]);
  return session ? (
    <QueryClientProvider client={queryClient}>
      <EditorRoom session={session} day={day} api={api} />
    </QueryClientProvider>
  ) : (
    <main className="shared-day">
      <a href="/app/week">Planner</a>
      <p role={error ? "alert" : "status"}>{error || "Opening shared day…"}</p>
      {error && (
        <button type="button" onClick={() => location.reload()}>
          Retry
        </button>
      )}
    </main>
  );
}
