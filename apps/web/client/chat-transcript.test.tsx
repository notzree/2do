import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import type { FlueConversationMessage } from "@flue/sdk";
import { ChatTranscript } from "./chat-transcript.tsx";
import type { OutgoingMessage } from "./chats.ts";

function render(messages: FlueConversationMessage[], outgoing?: OutgoingMessage) {
  return renderToStaticMarkup(
    <ChatTranscript chat="me" stopped={false} busy={Boolean(outgoing)} settled={new Set()} messages={messages}
      events={[]} outgoing={outgoing}>{null}</ChatTranscript>,
  );
}

it("shows the assistant answer and a collapsed action summary in Quick chat", () => {
  const html = render([{
    id: "answer", role: "assistant", purpose: "assistant", display: "visible",
    parts: [
      { type: "reasoning", text: "Private reasoning", state: "done" },
      { type: "dynamic-tool", toolName: "mcp__planner__searchTasks", toolCallId: "lookup",
        state: "output-available", input: { query: "lookup argument" }, output: "lookup result" },
      { type: "text", text: "Your review starts at eleven.", state: "done" },
    ],
  }]);
  expect(html).toContain("Your review starts at eleven.");
  expect(html).toContain("Searched tasks");
  for (const detail of ["Private reasoning", "mcp__planner__", "lookup argument", "lookup result"])
    expect(html).not.toContain(detail);
});

it("keeps a repeated outgoing text visible until its own echo arrives", () => {
  const message: FlueConversationMessage = {
    id: "earlier", role: "user", purpose: "user", display: "visible",
    parts: [{ type: "text", text: "Thanks", state: "done" }],
  };
  const outgoing = { key: "request", text: "Thanks", timestamp: "2026-11-28T12:00:00Z", after: message.id };
  expect(render([message], outgoing)).toContain("data-pending");
  const echo = { ...message, id: "later", submissionId: "receipt" };
  expect(render([message, echo], outgoing)).not.toContain("data-pending");
  expect(render([message, echo], { ...outgoing, submissionId: "receipt" })).not.toContain("data-pending");
});
