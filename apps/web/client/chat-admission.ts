import { z } from "zod";

export const cleanMessage = (text: string) =>
  text
    .replace(/^\[2do turn [^\]]+\]\n/, "")
    .replace(/^\[Planner date [^\]]+\]\n\n/, "")
    .split("\n\n[Planner context:")[0]
    .replace(/\n\n\[Referenced conversations: [^\]]+\]$/, "");

const intent = z.object({
  input: z.string(),
  body: z.string(),
  key: z.uuid(),
  message: z.string(),
  scope: z.array(z.string()),
});
type Intent = z.infer<typeof intent>;

// sessionStorage survives a reload and isolates independent tabs. Scope the
// journal to the verified planner so a change of login cannot replay a send.
export function prepareAdmission(
  owner: string, chat: string, input: string, body: string, scope: string[], message: string,
) {
  const name = "2do.chat.admissions.v1/" + owner + "/" + chat;
  const read = () => intent.array().parse(JSON.parse(sessionStorage.getItem(name) ?? "[]"));
  let entries: Intent[];
  try {
    entries = read();
  } catch {
    throw new Error("Could not read this tab’s chat outbox. Keep this tab open and check browser storage before retrying.");
  }
  let pending = entries.find(entry => entry.body === body);
  if (!pending && body === input && !scope.length) {
    // Selection and attachment context may no longer be mounted after a reload.
    // Retrying the original text uses the frozen payload and scope.
    const matches = entries.filter(entry => entry.input === input);
    if (matches.length === 1) pending = matches[0];
    if (matches.length > 1) throw new Error("Multiple pending sends used this text. Restore the intended context before retrying.");
  }
  if (!pending) {
    pending = { input, body, scope, message, key: crypto.randomUUID() };
    try {
      sessionStorage.setItem(name, JSON.stringify([...entries, pending]));
    } catch {
      throw new Error("Could not save this message to the chat outbox. Check browser storage and retry.");
    }
  }
  const key = pending.key;
  return {
    pending,
    acknowledged() {
      try {
        const remaining = read().filter(entry => entry.key !== key);
        if (remaining.length) sessionStorage.setItem(name, JSON.stringify(remaining));
        else sessionStorage.removeItem(name);
      } catch {
        // The server already accepted the message; storage failures must not abort tracking.
      }
    },
  };
}
