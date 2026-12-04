import type { RoutineEvent } from "../interfaces/agent-events.ts";

// Preserve the wire shape of submissions pending from the original Gmail adapter.
export function routineMessage(
  instruction: string,
  day: string,
  zone: string,
  event?: RoutineEvent,
  standing = "",
) {
  const email = event?.kind === "email.received";
  return {
    kind: "signal" as const,
    type: email ? "gmail_routine" : "planner_routine",
    body: instruction,
    attributes: {
      localDate: day,
      timeZone: zone,
      ...(email && event.data && { email: event.data }),
      ...(standing && { handling: standing }),
    },
  };
}
