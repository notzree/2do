import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import * as Y from "yjs";
import { frame, packet } from "@2do/api/shared-day";
import { SharedDayConnection, type SyncStatus } from "./shared-day-connection.ts";

class Wire {
  static OPEN = 1;
  static instances: Wire[] = [];
  readyState = 0;
  messages: ArrayBuffer[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor() {
    Wire.instances.push(this);
  }
  send(data: ArrayBuffer) {
    this.messages.push(data);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(kind: number, bytes?: Uint8Array) {
    this.onmessage?.({ data: packet(kind, bytes) });
  }
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1000 });
  }
  kinds() {
    return this.messages.map((message) => new Uint8Array(message)[0]);
  }
}

let room: SharedDayConnection;
let win: EventTarget;
let statuses: SyncStatus[];
const ready = vi.fn(),
  unavailable = vi.fn(),
  references = vi.fn();
function start() {
  room = new SharedDayConnection(
    "/api/shared-days/owner/2026-11-29",
    "viewer",
    (s) => statuses.push(s),
    ready,
    unavailable,
    references,
  );
  return Wire.instances[0];
}
beforeEach(() => {
  Wire.instances = [];
  win = new EventTarget();
  statuses = [];
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal("window", win);
  vi.stubGlobal("location", { origin: "http://localhost" });
  vi.stubGlobal("WebSocket", Wire);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ owner: true })));
});
afterEach(() => {
  room?.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps a single wire when the browser goes online before its offline copy has loaded", () => {
  const diskRead: { onsuccess?: () => void; result: Uint8Array[] } = { result: [] };
  const tx = {
    objectStore: () => ({ getAll: () => diskRead, clear: vi.fn(), add: vi.fn() }),
    oncomplete: undefined as (() => void) | undefined,
  };
  const open: { onsuccess?: () => void; result: unknown } = {
    result: { transaction: () => tx, close: vi.fn() },
  };
  vi.stubGlobal("indexedDB", { open: () => open });
  const wire = start();
  win.dispatchEvent(new Event("online"));
  const offline = new Y.Doc();
  offline.getXmlFragment("default").insert(0, [new Y.XmlElement("paragraph")]);
  diskRead.result.push(Y.encodeStateAsUpdate(offline));
  wire.open();
  wire.receive(frame.vector, Y.encodeStateVector(new Y.Doc()));
  expect(ready).not.toHaveBeenCalled();
  open.onsuccess!();
  diskRead.onsuccess!();
  tx.oncomplete!();
  vi.advanceTimersByTime(65);
  expect(Wire.instances).toHaveLength(1);
  expect(fetch).not.toHaveBeenCalled();
  expect(ready).toHaveBeenCalledTimes(1);
  expect(unavailable).toHaveBeenLastCalledWith(false);
  expect(room.doc.getXmlFragment("default").length).toBe(1);
  const peer = new Y.Doc();
  for (const bytes of wire.messages) {
    if (new Uint8Array(bytes)[0] === frame.update) Y.applyUpdate(peer, new Uint8Array(bytes, 1));
  }
  expect(peer.getXmlFragment("default").length).toBe(1);
  room.destroy();
  expect(wire.readyState).toBe(3);
});

it("syncs online after IndexedDB rejects the initial open and surfaces the backup failure", () => {
  const open: { onerror?: () => void } = {};
  vi.stubGlobal("indexedDB", { open: () => open });
  const wire = start();
  open.onerror!();
  expect(unavailable).toHaveBeenCalledWith(true);
  wire.open();
  wire.receive(frame.vector, Y.encodeStateVector(new Y.Doc()));
  wire.receive(frame.ack);
  expect(ready).toHaveBeenCalled();
  expect(statuses.at(-1)).toBe("Saved");
  room.doc.getXmlFragment("default").insert(0, [new Y.XmlElement("paragraph")]);
  vi.advanceTimersByTime(65);
  expect(wire.kinds().at(-1)).toBe(frame.update);
});

it("forwards same-state awareness renewals and requests labels after sync and targeted invalidation", () => {
  vi.stubGlobal("indexedDB", { open: () => ({}) });
  const wire = start();
  wire.open();
  wire.receive(frame.vector, Y.encodeStateVector(new Y.Doc()));
  expect(references).toHaveBeenCalledTimes(1);
  const before = wire.kinds().filter((value) => value === frame.awareness).length;
  // This is the operation y-protocols uses when its half-timeout heartbeat fires.
  room.awareness.setLocalState(room.awareness.getLocalState());
  vi.advanceTimersByTime(100);
  expect(wire.kinds().filter((value) => value === frame.awareness)).toHaveLength(before + 1);
  wire.receive(frame.references);
  expect(references).toHaveBeenCalledTimes(2);
});

it("deduplicates reconnect probes and ignores a probe that resolves after unmount", async () => {
  vi.stubGlobal("indexedDB", { open: () => ({}) });
  const probe = Promise.withResolvers<Response>();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => probe.promise),
  );
  const wire = start();
  wire.open();
  wire.close();
  win.dispatchEvent(new Event("online"));
  win.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(700);
  expect(fetch).toHaveBeenCalledTimes(1);
  room.destroy();
  probe.resolve(Response.json({ owner: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(Wire.instances).toHaveLength(1);
  expect(wire.readyState).toBe(3);
});

it("offers the online editor with a warning when browser storage never finishes opening", () => {
  vi.stubGlobal("indexedDB", { open: () => ({}) });
  const wire = start();
  wire.open();
  wire.receive(frame.vector, Y.encodeStateVector(new Y.Doc()));
  vi.advanceTimersByTime(5_000);
  expect(ready).toHaveBeenCalledTimes(1);
  expect(unavailable).toHaveBeenCalledWith(true);
  expect(Wire.instances).toHaveLength(1);
});

it("probes /session and reconnects on code 4401, terminating only when /session denies access (H2)", async () => {
  vi.stubGlobal("indexedDB", { open: () => ({}) });
  const wire = start();
  wire.open();
  wire.receive(frame.vector, Y.encodeStateVector(new Y.Doc()));
  wire.readyState = 3;
  wire.onclose?.({ code: 4401 });
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(Wire.instances).toHaveLength(2);
  expect(statuses).not.toContain("Access or edit rejected");

  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }));
  const second = Wire.instances[1];
  second.open();
  second.readyState = 3;
  second.onclose?.({ code: 4401 });
  await vi.advanceTimersByTimeAsync(0);
  expect(statuses.at(-1)).toBe("Access or edit rejected");
  expect(Wire.instances).toHaveLength(2);
});

it("flushes edits on visibilitychange and pagehide and prevents unload while edits are unacknowledged (H14)", () => {
  const open: { onerror?: () => void } = {};
  vi.stubGlobal("indexedDB", { open: () => open });
  const docTarget = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", docTarget);
  const wire = start();
  open.onerror!();
  wire.open();
  wire.receive(frame.vector, Y.encodeStateVector(new Y.Doc()));
  wire.receive(frame.ack);

  // Idle & acknowledged: beforeunload must not prompt.
  const idleUnload = new Event("beforeunload", { cancelable: true });
  win.dispatchEvent(idleUnload);
  expect(idleUnload.defaultPrevented).toBe(false);

  // Queued edit flushes immediately on visibilitychange when hidden.
  const updatesBefore = wire.kinds().filter((k) => k === frame.update).length;
  room.doc.getXmlFragment("default").insert(0, [new Y.XmlElement("paragraph")]);
  docTarget.hidden = true;
  docTarget.dispatchEvent(new Event("visibilitychange"));
  expect(wire.kinds().filter((k) => k === frame.update).length).toBe(updatesBefore + 1);

  // While unacknowledged, beforeunload prevents unload; after ack, it does not.
  const pendingUnload = new Event("beforeunload", { cancelable: true });
  win.dispatchEvent(pendingUnload);
  expect(pendingUnload.defaultPrevented).toBe(true);
  wire.receive(frame.ack);
  const ackedUnload = new Event("beforeunload", { cancelable: true });
  win.dispatchEvent(ackedUnload);
  expect(ackedUnload.defaultPrevented).toBe(false);

  // pagehide also flushes queued edits immediately.
  const updatesBeforePagehide = wire.kinds().filter((k) => k === frame.update).length;
  room.doc.getXmlFragment("default").insert(0, [new Y.XmlElement("paragraph")]);
  win.dispatchEvent(new Event("pagehide"));
  expect(wire.kinds().filter((k) => k === frame.update).length).toBe(updatesBeforePagehide + 1);
});

it("ignores non-binary, empty, and malformed WebSocket frames without throwing (M20)", () => {
  vi.stubGlobal("indexedDB", { open: () => ({}) });
  const wire = start();
  wire.open();
  wire.receive(frame.vector, Y.encodeStateVector(new Y.Doc()));
  expect(() =>
    wire.onmessage?.({ data: "unexpected-text" as unknown as ArrayBuffer }),
  ).not.toThrow();
  expect(() => wire.onmessage?.({ data: new ArrayBuffer(0) })).not.toThrow();
  // Corrupt Yjs update & awareness payloads should be caught without breaking the handler.
  expect(() =>
    wire.receive(frame.update, new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff])),
  ).not.toThrow();
  expect(() =>
    wire.receive(frame.awareness, new Uint8Array([0xff, 0xff, 0xff])),
  ).not.toThrow();

  // Valid frames after malformed ones still work.
  wire.receive(frame.references);
  expect(references).toHaveBeenCalledTimes(2);
});
