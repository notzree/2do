import { defineMcpConnection } from "@flue/runtime";
import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import type { ConnectorEnv } from "../connectors/connection.ts";
import { agentTurn } from "../mcp/connection.ts";
import { chatTurnHeader } from "../interfaces/chats.ts";
import { gmailAgentConnectionName } from "../connectors/auth.ts";

export function authoredRequest(body: string) {
  return body
    .replace(chatTurnHeader, "")
    .replace(/^\[Planner date [^\]\n]+\]\n*/, "")
    .split(/\n\n\[(?:Planner context|Referenced conversations):/)[0]
    .trim();
}
export function gmailHistoryConnection(bindings: Env, owner: string) {
  const env = bindings as unknown as ConnectorEnv;
  const conn = env.GOOGLE_CONNECTION.getByName(
    gmailAgentConnectionName(env.USER_PLANNER.idFromName(owner).toString()),
  );
  const handler = createMcpHandler(() => {
    const server = new Server(
      { name: "twodo-gmail", version: "1" },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler("tools/list", async () => ({
      tools: [
        {
          name: "readRequestedGmail",
          description:
            "Search the connected Gmail mailbox through Google's MCP server when explicitly requested in this Main turn. Cite the returned links. Follow nextPage when more results are needed.",
          inputSchema: {
            type: "object",
            properties: { page: { type: "integer", minimum: 0, maximum: 20 } },
            additionalProperties: false,
          },
        },
      ],
    }));
    server.setRequestHandler("tools/call", async ({ params }) => {
      const turn = agentTurn(owner);
      if (params.name !== "readRequestedGmail" || (!turn?.mailRequest && !turn?.mailPage) || (turn.origin !== "chat" && !turn.mailPage))
        throw new Error("Gmail history requires a current user request in Main.");
      if (!turn.mailGeneration)
        throw new Error("Connect Gmail search in Settings → Agents before looking up email.");
      const page = params.arguments?.page ?? 0;
      if (typeof page !== "number") throw new Error("Invalid page.");
      if (turn.mailPage && page < turn.mailPage) throw new Error("Request the next page of the approved search.");
      turn.usedMail = true;
      const result = await conn.historyRequest(
        turn.mailRequest ?? "",
        turn.submission,
        JSON.stringify(turn.calendar ?? new Date().toISOString()),
        page,
        turn.mailGeneration,
      );
      if (agentTurn(owner)?.submission !== turn.submission)
        throw new Error("This Gmail request has expired.");
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    });
    return server;
  });
  return {
    connection: defineMcpConnection({
      name: "gmail",
      url: "https://gmail.internal/mcp",
      fetch: (input, init) => handler.fetch(new Request(input, init)),
    }),
    close: (turn: string, approved: boolean) => conn.closeHistoryTurn(turn, approved),
  };
}
