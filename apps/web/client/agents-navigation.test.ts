import { afterEach, expect, it, vi } from "vite-plus/test";
import { agentsHref, currentAgents } from "./agents-navigation.ts";

afterEach(() => vi.unstubAllGlobals());

function visit(path: string) {
  vi.stubGlobal("location", new URL("https://planner.test" + path));
  return currentAgents();
}

it("rejects malformed percent-encoding, path traversal, and missing IDs in agents routes (H13)", () => {
  expect(visit("/app/agents/chat/%E0%A4%A")).toMatchObject({ page: "chats", id: undefined });
  expect(visit("/app/agents/chat/..%2F..%2Fplan")).toMatchObject({ page: "chats", id: undefined });
  expect(visit("/app/agents/chat/me%2Fabort")).toMatchObject({ page: "chats", id: undefined });
  expect(visit("/app/agents/chat")).toMatchObject({ page: "chats", id: undefined });
  expect(visit("/app/agents/chat/me")).toMatchObject({ page: "main", id: undefined });

  const chatId = crypto.randomUUID();
  expect(visit("/app/agents/chat/" + chatId)).toMatchObject({ page: "chat", id: chatId });

  expect(visit("/app/agents/item")).toMatchObject({ page: "attention", id: undefined });
  expect(visit("/app/agents/item/..%2Fsecret")).toMatchObject({ page: "attention", id: undefined });
  expect(visit("/app/agents/item/foo..bar")).toMatchObject({ page: "attention", id: undefined });
  expect(visit("/app/agents/item/device-" + chatId)).toMatchObject({
    page: "item",
    id: "device-" + chatId,
  });

  expect(agentsHref({ page: "chat" })).toBe("/app/agents/chats");
  expect(agentsHref({ page: "item" })).toBe("/app/agents/attention");
});
