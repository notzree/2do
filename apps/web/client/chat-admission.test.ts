import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { prepareAdmission } from "./chat-admission.ts";

beforeEach(() => {
  const items = new Map<string,string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => items.set(k, v),
    removeItem: (k: string) => items.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

it("replays the frozen message and scope when editor context is gone, then starts a new turn after acknowledgement", () => {
  const first = prepareAdmission("alice", "me", "help", "help with a selection", ["active-sides"], "original dated payload");
  const retry = prepareAdmission("alice", "me", "help", "help", [], "new day");
  expect(retry.pending).toEqual(first.pending);
  expect(prepareAdmission("bob", "me", "help", "help", [], "other account").pending.key).not.toBe(first.pending.key);
  retry.acknowledged();
  expect(prepareAdmission("alice", "me", "help", "help", [], "new turn").pending.key).not.toBe(first.pending.key);
});

it("acknowledging one pending send preserves other unanswered sends", () => {
  const a = prepareAdmission("alice", "me", "one", "one", [], "one");
  const b = prepareAdmission("alice", "me", "two", "two", [], "two");
  a.acknowledged();
  expect(prepareAdmission("alice", "me", "two", "two", [], "two").pending.key).toBe(b.pending.key);
});

it("does not throw from acknowledged() when sessionStorage fails (H14)", () => {
  const entry = prepareAdmission("alice", "me", "one", "one", [], "one");
  vi.stubGlobal("sessionStorage", {
    getItem: () => {
      throw new Error("storage blocked");
    },
    setItem: () => {
      throw new Error("storage blocked");
    },
    removeItem: () => {
      throw new Error("storage blocked");
    },
  });
  expect(() => entry.acknowledged()).not.toThrow();
});
