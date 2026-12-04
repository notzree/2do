import { eventDefinitions, type AgentEventKind } from "@2do/api/agent-events";
import { agentsHref, openAgents } from "./agents-navigation.ts";

export function HandlingChatLink({
  event,
  children,
}: {
  event: AgentEventKind;
  children: string;
}) {
  const route = { page: "main", compose: true } as const;
  return (
    <a
      href={agentsHref(route)}
      onClick={async (e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
        e.preventDefault();
        const { setDraft, useChats } = await import("./chats.ts");
        const existing = useChats.getState().composers.me;
        if (!existing?.draft && !existing?.attachment && !existing?.replyTarget && !existing?.busy)
          setDraft(
            "me",
            eventDefinitions[event].chatStarter,
          );
        openAgents(route);
      }}
    >
      {children}
    </a>
  );
}
