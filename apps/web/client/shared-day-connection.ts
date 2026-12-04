import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import { frame, packet } from "@2do/api/shared-day";

export type SyncStatus = "Connecting" | "Offline" | "Saving" | "Saved" | "Access or edit rejected";
const network = Symbol("shared-day-network");
const backup = Symbol("shared-day-backup");

// Keep the y-indexeddb database name and update format so existing offline
// edits survive the upgrade. A failed database transaction must never hold up
// the wire handshake. Concurrent tabs append independently to the same log.
function openBackup(name: string, doc: Y.Doc, restored: () => void, unavailable: () => void) {
  let db: IDBDatabase | undefined;
  let stopped = false;
  let updates = 0;
  // A blocked browser database can stay pending indefinitely. Let the online
  // editor open with a warning; a later successful read still merges its edits.
  const slowOpen = setTimeout(unavailable, 5_000);

  function close() {
    stopped = true;
    clearTimeout(slowOpen);
    doc.off("update", append);
    db?.close();
  }
  function fail() {
    if (stopped) return;
    close();
    unavailable();
  }

  function transaction() {
    const tx = db!.transaction("updates", "readwrite");
    tx.onabort = fail;
    return tx;
  }

  // Read, merge and replace in one transaction so compaction also preserves
  // edits another tab committed since our last read.
  function compact(tx: IDBTransaction) {
    const store = tx.objectStore("updates");
    const read = store.getAll();
    read.onsuccess = () => {
      if (stopped) return;
      try {
        doc.transact(() => {
          for (const bytes of read.result) Y.applyUpdate(doc, new Uint8Array(bytes), backup);
        }, backup);
        store.clear();
        store.add(Y.encodeStateAsUpdate(doc));
      } catch {
        tx.abort();
      }
    };
  }

  function append(bytes: Uint8Array, origin: unknown) {
    if (origin === backup || stopped) return;
    try {
      const tx = transaction();
      tx.objectStore("updates").add(bytes);
      if (++updates >= 500) {
        updates = 0;
        compact(tx);
      }
    } catch {
      fail();
    }
  }

  try {
    const open = indexedDB.open(name);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("updates", { autoIncrement: true });
      open.result.createObjectStore("custom");
    };
    open.onerror = fail;
    open.onblocked = fail;
    open.onsuccess = () => {
      db = open.result;
      if (stopped) {
        db.close();
        return;
      }
      db.onversionchange = fail;
      db.onclose = fail;
      try {
        const initial = transaction();
        doc.on("update", append);
        compact(initial);
        initial.oncomplete = () => {
          clearTimeout(slowOpen);
          if (!stopped) restored();
        };
      } catch {
        fail();
      }
    };
  } catch {
    fail();
  }
  return close;
}

export class SharedDayConnection {
  readonly doc = new Y.Doc();
  readonly awareness = new Awareness(this.doc);
  private readonly closeBackup: () => void;
  private socket?: WebSocket;
  private probe?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private presenceTimer?: ReturnType<typeof setTimeout>;
  private retry?: ReturnType<typeof setTimeout>;
  private queue: Uint8Array[] = [];
  private outstanding = 0;
  private live = false;
  private closed = false;
  private backupSettled = false;
  private backupDown = false;
  private dirtyOffline = false;
  private revealed = false;
  private attempts = 0;
  constructor(
    private api: string,
    private viewer: string,
    private status: (s: SyncStatus) => void,
    private initialized: () => void,
    backupUnavailable: (unavailable: boolean) => void = () => {},
    private referencesChanged: () => void = () => {},
  ) {
    this.doc.getXmlFragment("default");
    this.doc.on("update", (bytes: Uint8Array, origin: unknown) => {
      if (origin === network || this.closed) return;
      if (!this.live) {
        if (origin !== backup) this.dirtyOffline = true;
        return;
      }
      this.queue.push(bytes);
      this.status("Saving");
      this.timer ??= setTimeout(() => this.flush(), 65);
    });
    this.awareness.on(
      "update",
      (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        if (
          origin !== network &&
          this.live &&
          [...added, ...updated, ...removed].includes(this.doc.clientID)
        )
          this.presenceTimer ??= setTimeout(() => {
            this.presenceTimer = undefined;
            this.send(frame.awareness, encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
          }, 100);
      },
    );
    const backupState = (unavailable: boolean) => {
      if (this.closed) return;
      this.backupSettled = true;
      this.backupDown = unavailable;
      backupUnavailable(unavailable);
      this.reveal();
    };
    this.closeBackup = openBackup(
      "2do-room/" + viewer + "/" + api,
      this.doc,
      () => backupState(false),
      () => backupState(true),
    );
    window.addEventListener("online", this.online);
    window.addEventListener("pagehide", this.pageHide);
    window.addEventListener("beforeunload", this.beforeUnload);
    if (typeof document !== "undefined")
      document.addEventListener("visibilitychange", this.visibilityChange);
    this.connect();
  }
  private reveal() {
    // Present the merged local and server document on an ordinary warm start.
    if (
      this.revealed ||
      !this.backupSettled ||
      (!this.live && !this.doc.getXmlFragment("default").length)
    )
      return;
    this.revealed = true;
    this.initialized();
  }
  private online = () => {
    if (this.closed || this.socket || this.probe) return;
    clearTimeout(this.retry);
    void this.reconnect();
  };
  private pageHide = () => {
    this.flush();
  };
  private visibilityChange = () => {
    if (typeof document !== "undefined" && document.hidden) this.flush();
  };
  private beforeUnload = (event: BeforeUnloadEvent) => {
    this.flush();
    if (this.queue.length > 0 || this.outstanding > 0 || (this.dirtyOffline && this.backupDown)) {
      event.preventDefault();
    }
  };
  private send(kind: number, data?: Uint8Array) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(packet(kind, data));
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.live || !this.queue.length) return;
    const update = Y.mergeUpdates(this.queue);
    this.queue = [];
    this.outstanding++;
    this.send(frame.update, update);
  }
  private async reconnect() {
    if (this.closed || this.socket || this.probe) return;
    const probe = (this.probe = new AbortController());
    try {
      const res = await fetch(this.api + "/session", {
        redirect: "error",
        headers: { "X-Planner-Scope": this.viewer },
        signal: probe.signal,
      });
      if (probe.signal.aborted) return;
      if ([401, 403, 404, 412].includes(res.status)) {
        this.closed = true;
        this.status("Access or edit rejected");
        return;
      }
    } catch {
      // A transient failure can be retried by the socket backoff.
    } finally {
      this.probe = undefined;
    }
    this.connect();
  }
  private connect() {
    if (this.closed || this.socket) return;
    const url = new URL(this.api + "/socket", location.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("viewer", this.viewer);
    const ws = (this.socket = new WebSocket(url));
    ws.binaryType = "arraybuffer";
    ws.onopen = () => {
      if (ws === this.socket) this.send(frame.vector, Y.encodeStateVector(this.doc));
    };
    ws.onmessage = (event) => {
      if (this.closed || ws !== this.socket) return;
      if (!(event.data instanceof ArrayBuffer) || event.data.byteLength < 1) return;
      const kind = new Uint8Array(event.data, 0, 1)[0],
        bytes = new Uint8Array(event.data, 1);
      try {
        if (kind === frame.update) {
          Y.applyUpdate(this.doc, bytes, network);
        } else if (kind === frame.vector) {
          this.live = true;
          this.attempts = 0;
          this.reveal();
          this.referencesChanged();
          this.outstanding++;
          this.send(frame.update, Y.encodeStateAsUpdate(this.doc, bytes));
          this.send(frame.awareness, encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
        } else if (kind === frame.ack) {
          this.outstanding = Math.max(0, this.outstanding - 1);
          if (!this.queue.length && !this.outstanding) {
            this.dirtyOffline = false;
            this.status("Saved");
          }
        } else if (kind === frame.awareness) {
          applyAwarenessUpdate(this.awareness, bytes, network);
        } else if (kind === frame.references) {
          this.referencesChanged();
        }
      } catch {
        // Ignore malformed frames so a bad packet cannot break the live connection handler.
      }
    };
    ws.onclose = (event) => {
      if (ws !== this.socket) return;
      this.socket = undefined;
      this.live = false;
      this.queue = [];
      this.outstanding = 0;
      clearTimeout(this.timer);
      this.timer = undefined;
      clearTimeout(this.presenceTimer);
      this.presenceTimer = undefined;
      if (this.closed) return;
      removeAwarenessStates(
        this.awareness,
        [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID),
        network,
      );
      if (event.code === 1008) {
        this.closed = true;
        this.status("Access or edit rejected");
        return;
      }
      if (event.code === 4401) {
        this.status("Offline");
        void this.reconnect();
        return;
      }
      this.status("Offline");
      this.retry = setTimeout(
        () => void this.reconnect(),
        Math.min(15_000, 500 * 2 ** this.attempts++),
      );
    };
  }
  destroy() {
    window.removeEventListener("online", this.online);
    window.removeEventListener("pagehide", this.pageHide);
    window.removeEventListener("beforeunload", this.beforeUnload);
    if (typeof document !== "undefined")
      document.removeEventListener("visibilitychange", this.visibilityChange);
    this.flush();
    this.closed = true;
    this.probe?.abort();
    clearTimeout(this.retry);
    clearTimeout(this.presenceTimer);
    clearTimeout(this.timer);
    if (this.socket) {
      const ws = this.socket;
      this.socket = undefined;
      ws.onopen = ws.onmessage = ws.onclose = null;
      ws.close();
    }
    this.closeBackup();
    this.awareness.destroy();
    this.doc.destroy();
  }
}
