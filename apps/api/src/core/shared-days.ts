import type { Notebook } from "./notebook.ts";
import * as Y from "yjs";
import { emptyPage, writePage, type NotebookDoc } from "../interfaces/notebook.ts";
import { frame, maxSharedBytes, packet, type ParagraphEdit } from "../interfaces/shared-day.ts";
import { paragraphs, projection, syncProjection } from "./shared-day-document.ts";
import { PlannerError } from "./planner.ts";
import { constantTimeEqual, hmacHex } from "./constant-time.ts";

export function signSharedInvite(secret: string, owner: string, day: string, nonce: string) {
  return `${nonce}.${hmacHex(secret, `shared-day-invite:${owner}:${day}:${nonce}`)}`;
}

export function verifySharedInvite(secret: string, owner: string, day: string, token: string) {
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const nonce = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  if (!/^[a-f0-9]{32}$/.test(mac)) return false;
  return constantTimeEqual(hmacHex(secret, `shared-day-invite:${owner}:${day}:${nonce}`), mac);
}

import { readPresence, encodePresence, type Presence } from "./shared-presence.ts";

type Peer = { day: string; viewer: string; expires: number; presence?: Presence };
type Room = { day: string; dirty: number; patches: number };
const copy = (bytes: Uint8Array) => new Uint8Array(bytes).buffer;

export class SharedDays {
  private get sql() {
    return this.ctx.storage.sql;
  }
  // Only live WebSocket writes reuse a document. Rollback-only agent previews
  // always read independently, and failed validation discards the candidate.
  private readonly active = new Map<string, { doc: Y.Doc; sizeBound: number }>();
  constructor(
    private readonly ctx: DurableObjectState,
    private readonly inviteSecret?: string,
  ) {}

  // Run once from the Durable Object initialization gate, after the planner schema.
  // All DDL (including the marker table) is committed atomically on upgrade.
  migrate() {
    if (
      this.sql
        .exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shared_day_label_change'")
        .toArray().length
    )
      return;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS shared_day(day TEXT PRIMARY KEY, base BLOB NOT NULL, dirty INTEGER NOT NULL DEFAULT 0, patches INTEGER NOT NULL DEFAULT 0, invite TEXT)",
      );
      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS shared_day_patch(seq INTEGER PRIMARY KEY, day TEXT NOT NULL, bytes BLOB NOT NULL)",
      );
      this.sql.exec("CREATE INDEX IF NOT EXISTS shared_patch_day ON shared_day_patch(day,seq)");
      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS shared_day_member(day TEXT, viewer TEXT, PRIMARY KEY(day,viewer))",
      );
      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS shared_task_receipt(day TEXT, id TEXT, title TEXT NOT NULL, PRIMARY KEY(day,id))",
      );
      for (const event of ["INSERT", "UPDATE"]) {
        this.sql.exec(
          `CREATE TRIGGER IF NOT EXISTS shared_day_${event} AFTER ${event} ON day_page BEGIN UPDATE shared_day SET dirty=1 WHERE day=NEW.day; END`,
        );
      }

      this.sql.exec("CREATE TABLE shared_day_label_change(day TEXT PRIMARY KEY)");
      for (const [table, kinds] of [
        ["task", "'taskRef','graphRef'"],
        ["planner_goal", "'goalRef'"],
      ]) {
        this.sql.exec(`CREATE TRIGGER shared_day_title_${table} AFTER UPDATE OF document ON ${table}
          WHEN json_extract(OLD.document,'$.title') IS NOT json_extract(NEW.document,'$.title')
          BEGIN
            INSERT INTO shared_day_label_change(day)
            SELECT room.day FROM shared_day room JOIN day_page page ON page.day=room.day
            WHERE EXISTS (
              SELECT 1 FROM json_each(page.document,'$.content') block
              WHERE json_extract(block.value,'$.attrs.id')=NEW.id
                AND json_extract(block.value,'$.type') IN (${kinds})
            ) ON CONFLICT(day) DO NOTHING;
          END`);
      }
    });
  }
  private page(day: string): NotebookDoc {
    const row = this.sql
      .exec<{ document: string }>("SELECT document FROM day_page WHERE day=?", day)
      .toArray()[0];
    return row ? JSON.parse(row.document) : emptyPage().doc;
  }
  open(day: string) {
    if (this.sql.exec("SELECT 1 FROM shared_day WHERE day=?", day).toArray().length) return;
    const doc = new Y.Doc();
    syncProjection(doc, this.page(day));
    const base = Y.encodeStateAsUpdate(doc);
    if (base.length > maxSharedBytes) throw new PlannerError(413, "Page is too large to share.");
    this.sql.exec("INSERT INTO shared_day(day,base) VALUES(?,?)", day, copy(base));
  }
  content(day: string) {
    this.requireRoom(day);
    return this.page(day);
  }
  referenceTitles(day: string) {
    const rows = this.sql.exec<{ id: string; title: string }>(
      `
      SELECT DISTINCT json_extract(block.value,'$.attrs.id') AS id,
        COALESCE(json_extract(task.document,'$.title'), json_extract(goal.document,'$.title')) AS title
      FROM day_page page, json_each(page.document,'$.content') block
      LEFT JOIN task ON json_extract(block.value,'$.type') IN ('taskRef','graphRef') AND task.id=json_extract(block.value,'$.attrs.id')
      LEFT JOIN planner_goal goal ON json_extract(block.value,'$.type')='goalRef' AND goal.id=json_extract(block.value,'$.attrs.id')
      WHERE page.day=? AND (task.id IS NOT NULL OR goal.id IS NOT NULL)`,
      day,
    );
    return Object.fromEntries([...rows].map((row) => [row.id, row.title]));
  }
  async addTask(notebook: Notebook, day: string, viewer: string, id: string, title: string) {
    this.requireRoom(day);
    if (this.hasReceipt(day, id, title)) return;
    const appendTask = (page: ReturnType<Notebook["readDay"]>) => {
      const next = writePage.parse({
        ...page,
        doc: { type: "doc", content: [...page.doc.content, { type: "taskRef", attrs: { id } }] },
        newTasks: [{ id, title }],
      });
      if (new TextEncoder().encode(JSON.stringify(next)).length > maxSharedBytes)
        throw new PlannerError(413, "Page is too large.");
      return next;
    };
    const next = appendTask(notebook.readDay(day));
    await notebook.saveDay(
      day,
      next,
      () => {
        this.authorize(day, viewer);
        this.sql.exec("INSERT INTO shared_task_receipt(day,id,title) VALUES(?,?,?)", day, id, title);
      },
      (latest) => (this.hasReceipt(day, id, title) ? null : appendTask(latest)),
    );
  }
  requireRoom(day: string) {
    const room = this.sql
      .exec<Room>("SELECT day,dirty,patches FROM shared_day WHERE day=?", day)
      .toArray()[0];
    if (!room) throw new PlannerError(404, "Open this day in the shared editor first.");
    return room;
  }
  private load(room: Room) {
    const doc = new Y.Doc();
    doc.getXmlFragment("default");
    const { base } = this.sql
      .exec<{ base: ArrayBuffer }>("SELECT base FROM shared_day WHERE day=?", room.day)
      .one();
    Y.applyUpdate(doc, new Uint8Array(base));
    for (const row of this.sql.exec<{ bytes: ArrayBuffer }>(
      "SELECT bytes FROM shared_day_patch WHERE day=? ORDER BY seq",
      room.day,
    ))
      Y.applyUpdate(doc, new Uint8Array(row.bytes));
    return doc;
  }
  private persist(room: Room, doc: Y.Doc, delta: Uint8Array) {
    this.active.delete(room.day);
    if (room.patches >= 31 || delta.length > 64 * 1024) {
      this.sql.exec(
        "UPDATE shared_day SET base=?,patches=0,dirty=0 WHERE day=?",
        copy(Y.encodeStateAsUpdate(doc)),
        room.day,
      );
      this.sql.exec("DELETE FROM shared_day_patch WHERE day=?", room.day);
    } else {
      this.sql.exec("INSERT INTO shared_day_patch(day,bytes) VALUES(?,?)", room.day, copy(delta));
      this.sql.exec("UPDATE shared_day SET patches=patches+1,dirty=0 WHERE day=?", room.day);
    }
  }
  // Legacy saves, task deletions and reviewed agent commands all update day_page.
  // Reconcile its committed projection into the existing CRDT, preserving edit anchors.
  private reconcile(day: string) {
    const room = this.requireRoom(day);
    const doc = this.load(room);
    if (room.dirty) {
      const vector = Y.encodeStateVector(doc);
      syncProjection(doc, this.page(day));
      const delta = Y.encodeStateAsUpdate(doc, vector);
      this.persist(room, doc, delta);
      return { doc, delta };
    }
    return { doc };
  }
  private closePeer(ws: WebSocket, code: number, reason: string) {
    try {
      ws.close(code, reason);
    } finally {
      this.disconnect(ws);
    }
  }
  private broadcast(day: string, data: ArrayBuffer, except?: WebSocket) {
    for (const peer of this.ctx.getWebSockets(day)) {
      if (peer === except || peer.readyState !== WebSocket.OPEN) continue;
      const { expires } = peer.deserializeAttachment() as Peer;
      if (expires && expires <= Date.now()) this.closePeer(peer, 4401, "Session refresh required");
      else {
        try {
          peer.send(data);
        } catch {
          this.closePeer(peer, 1011, "Reconnect to sync");
        }
      }
    }
  }
  flush() {
    if (!this.ctx.getWebSockets().length) return;
    const changed = this.sql
      .exec<{ day: string; dirty: number; labels: number }>(`
      SELECT room.day, room.dirty, changes.day IS NOT NULL AS labels
      FROM shared_day room LEFT JOIN shared_day_label_change changes USING(day)
      WHERE room.dirty=1 OR changes.day IS NOT NULL`)
      .toArray();
    for (const { day, dirty, labels } of changed) {
      if (!this.ctx.getWebSockets(day).length) continue;
      if (dirty) {
        const { delta } = this.ctx.storage.transactionSync(() => this.reconcile(day));
        if (delta) this.broadcast(day, packet(frame.update, delta));
      }
      if (labels) {
        this.sql.exec("DELETE FROM shared_day_label_change WHERE day=?", day);
        this.broadcast(day, packet(frame.references));
      }
    }
  }
  private read(day: string) {
    this.flush();
    return this.ctx.storage.transactionSync(() => this.reconcile(day)).doc;
  }
  list(day: string) {
    const doc = this.read(day);
    return paragraphs(doc, projection(doc)).map(({ index: _index, ...p }) => p);
  }
  edit(day: string, input: ParagraphEdit) {
    // Runs inside the caller's transaction, including an agent's rollback-only preview.
    const { doc } = this.reconcile(day);
    const page = projection(doc);
    const block = paragraphs(doc, page).find((p) => p.anchor === input.anchor);
    if (!block) throw new PlannerError(409, "The paragraph was removed. Read the page again.");
    if (block.text === input.text) return;
    if (block.text !== input.expectedText)
      throw new PlannerError(409, "The paragraph changed. Read it again.");
    // Preserve marks on unchanged prefixes and suffixes around the replacement.
    const original = page.content[block.index];
    if (original.type !== "paragraph" && original.type !== "heading")
      throw new PlannerError(409, "Paragraph changed.");
    // Compare code points before converting back to UTF-16 run offsets. Two
    // different emoji can share half a surrogate pair across a style boundary.
    const before = Array.from(block.text);
    const after = Array.from(input.text);
    let prefix = 0;
    let start = 0;
    while (prefix < before.length && before[prefix] === after[prefix]) {
      start += before[prefix].length;
      prefix++;
    }
    let end = 0;
    for (
      let i = before.length - 1, j = after.length - 1;
      i >= prefix && j >= prefix && before[i] === after[j];
      i--, j--
    )
      end += before[i].length;
    const text = original.content ?? [];
    const slice = (from: number, to: number) => {
      let offset = 0;
      return text.flatMap((run) => {
        const part = run.text.slice(Math.max(0, from - offset), Math.max(0, to - offset));
        offset += run.text.length;
        return part ? [{ ...run, text: part }] : [];
      });
    };
    const replacement = input.text.slice(start, input.text.length - end);
    const content = [
      ...slice(0, start),
      ...(replacement ? [{ type: "text" as const, text: replacement }] : []),
      ...slice(block.text.length - end, block.text.length),
    ];
    page.content[block.index] = { type: original.type, ...(content.length && { content }) };
    this.writePage(day, page);
  }
  private writePage(day: string, page: NotebookDoc) {
    const json = JSON.stringify(page);
    if (new TextEncoder().encode(json).length > maxSharedBytes)
      throw new PlannerError(413, "Page is too large.");
    this.sql.exec(
      "INSERT INTO day_page(day,revision,document,commandHash) VALUES(?,1,?,'shared') ON CONFLICT(day) DO UPDATE SET revision=revision+1,document=excluded.document,commandHash='shared'",
      day,
      json,
    );
  }
  invite(day: string) {
    this.open(day);
    const row = this.sql
      .exec<{ invite: string | null }>("SELECT invite FROM shared_day WHERE day=?", day)
      .one();
    if (row.invite && (!this.inviteSecret || row.invite.includes("."))) return row.invite;
    const nonce = row.invite ?? crypto.randomUUID();
    const token = this.inviteSecret
      ? signSharedInvite(this.inviteSecret, this.ctx.id.toString(), day, nonce)
      : nonce;
    this.sql.exec("UPDATE shared_day SET invite=? WHERE day=?", token, day);
    return token;
  }
  revoke(day: string) {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("UPDATE shared_day SET invite=NULL WHERE day=?", day);
      this.sql.exec("DELETE FROM shared_day_member WHERE day=?", day);
    });
    for (const peer of this.ctx.getWebSockets(day)) {
      if ((peer.deserializeAttachment() as Peer).viewer !== this.ctx.id.toString())
        this.closePeer(peer, 1008, "Page access revoked");
    }
  }
  join(day: string, viewer: string, token: string) {
    const row = this.sql
      .exec<{ invite: string | null }>("SELECT invite FROM shared_day WHERE day=?", day)
      .toArray()[0];
    if (!row?.invite || !constantTimeEqual(row.invite, token))
      throw new PlannerError(403, "Invitation expired or invalid.");
    this.sql.exec("INSERT OR IGNORE INTO shared_day_member(day,viewer) VALUES(?,?)", day, viewer);
  }
  authorize(day: string, viewer: string) {
    if (
      viewer !== this.ctx.id.toString() &&
      !this.sql
        .exec("SELECT 1 FROM shared_day_member WHERE day=? AND viewer=?", day, viewer)
        .toArray().length
    )
      throw new PlannerError(403, "This day has not been shared with you.");
  }
  private hasReceipt(day: string, id: string, title: string) {
    const row = this.sql
      .exec<{ title: string }>(
        "SELECT title FROM shared_task_receipt WHERE day=? AND id=?",
        day,
        id,
      )
      .toArray()[0];
    if (row && row.title !== title)
      throw new PlannerError(409, "This command was already used for another task.");
    return !!row;
  }

  connect(day: string, viewer: string, expires: number) {
    this.authorize(day, viewer);
    this.requireRoom(day);
    const [client, server] = Object.values(new WebSocketPair());
    server.serializeAttachment({ day, viewer, expires } satisfies Peer);
    this.ctx.acceptWebSocket(server, [day]);
    return new Response(null, { status: 101, webSocket: client });
  }
  disconnect(ws: WebSocket) {
    const peer = ws.deserializeAttachment() as Peer | null;
    if (!peer) return;
    if (
      !this.ctx
        .getWebSockets(peer.day)
        .some((other) => other !== ws && other.readyState === WebSocket.OPEN)
    )
      this.active.delete(peer.day);
    if (peer.presence) {
      ws.serializeAttachment({ ...peer, presence: undefined });
      this.broadcast(
        peer.day,
        packet(frame.awareness, encodePresence({ ...peer.presence, state: null })),
        ws,
      );
    }
  }
  message(ws: WebSocket, message: string | ArrayBuffer) {
    const peer = ws.deserializeAttachment() as Peer;
    const { day, viewer } = peer;
    try {
      if (peer.expires && peer.expires <= Date.now()) {
        this.closePeer(ws, 4401, "Session refresh required");
        return;
      }
      this.authorize(day, viewer);
      if (typeof message === "string" || message.byteLength > maxSharedBytes + 1)
        throw new Error("Invalid frame");
      const [kind] = new Uint8Array(message, 0, 1);
      const bytes = new Uint8Array(message, 1);
      if (kind === frame.vector) {
        const doc = this.read(day);
        ws.send(packet(frame.update, Y.encodeStateAsUpdate(doc, bytes)));
        ws.send(packet(frame.vector, Y.encodeStateVector(doc)));
        for (const other of this.ctx.getWebSockets(day)) {
          const saved = (other.deserializeAttachment() as Peer).presence;
          if (other !== ws && saved?.state) ws.send(packet(frame.awareness, encodePresence(saved)));
        }
        return;
      }
      if (kind === frame.awareness && bytes.length < 4096) {
        const presence = readPresence(bytes, viewer === this.ctx.id.toString());
        if (peer.presence && peer.presence.client !== presence.client)
          throw new Error("Cursor identity changed");
        if (
          !peer.presence &&
          this.ctx
            .getWebSockets(day)
            .some(
              (other) =>
                other !== ws &&
                (other.deserializeAttachment() as Peer).presence?.client === presence.client,
            )
        )
          throw new Error("Cursor identity already connected");
        if (peer.presence && presence.clock < peer.presence.clock) return;
        ws.serializeAttachment({ ...peer, presence });
        this.broadcast(day, packet(frame.awareness, encodePresence(presence)), ws);
        return;
      }
      if (kind !== frame.update) throw new Error("Unexpected message");
      this.flush();
      const cached = this.active.get(day);
      this.active.delete(day);
      const accepted = this.ctx.storage.transactionSync(() => {
        const room = this.requireRoom(day);
        const doc = cached?.doc ?? this.load(room);
        let sizeBound = cached?.sizeBound ?? Y.encodeStateAsUpdate(doc).length;
        const before = this.page(day);
        const changes: Uint8Array[] = [];
        const collect = (update: Uint8Array) => changes.push(update);
        doc.on("update", collect);
        let page: NotebookDoc;
        try {
          Y.applyUpdate(doc, bytes);
          page = projection(doc);
        } finally {
          doc.off("update", collect);
        }
        if (!changes.length) return { doc, sizeBound };
        // A peer can arrange existing references, but cannot import private planner data by ID.
        const permitted = new Set(
          before.content.filter((n) => "attrs" in n).map((n) => n.type + ":" + n.attrs.id),
        );
        if (page.content.some((n) => "attrs" in n && !permitted.has(n.type + ":" + n.attrs.id)))
          throw new PlannerError(409, "Create new references with the page command.");
        sizeBound += changes.reduce((size, change) => size + change.length, 0);
        if (sizeBound > maxSharedBytes) sizeBound = Y.encodeStateAsUpdate(doc).length;
        if (sizeBound > maxSharedBytes)
          throw new PlannerError(413, "Shared history exceeds the page limit.");
        if (JSON.stringify(before) !== JSON.stringify(page)) this.writePage(day, page);
        const update = Y.mergeUpdates(changes);
        this.persist(room, doc, update);
        return { doc, sizeBound, update };
      });
      this.active.set(day, { doc: accepted.doc, sizeBound: accepted.sizeBound });
      if (accepted.update) this.broadcast(day, packet(frame.update, accepted.update));
      ws.send(packet(frame.ack));
    } catch (error) {
      this.closePeer(ws, 1008, error instanceof PlannerError ? error.message : "Invalid notebook update");
    }
  }
}
