import type { RoutineEvent } from "../interfaces/agent-events.ts";
import { routineMessage } from "./routine-message.ts";
import { dispatch } from "@flue/runtime";
import { Copilot } from "./copilot.ts";

export async function dispatchRoutine(
  owner: string,
  runId: string,
  instruction: string,
  day: string,
  zone: string,
  event?: RoutineEvent,
  admissionKey = runId,
) {
  await dispatch(Copilot, {
    id: `routine:${runId}:${owner}`,
    idempotencyKey: admissionKey,
    message: routineMessage(instruction,day,zone,event),
  });
}
