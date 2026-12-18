import { mutationOptions, queryOptions, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { reportingDay } from "@2do/api/plugin-reports";
import type { components } from "./openapi.d.ts";
import { api, PlannerRequestError } from "./query.ts";

export type Priorities = components["schemas"]["Priorities"];
export type Tuning = NonNullable<Priorities["tuning"]>;
export type Feedback = components["schemas"]["PriorityFeedback"];
export type Choice =
  | { action: "compare"; answer: Extract<Feedback, { action: "compare" }>["answer"] }
  | { action: "focus"; id: string | null }
  | { action: "mute"; muted: boolean }
  | { action: "reset" };

export function priorityTime(instant: string, day: string, timeZone: string) {
  const date = new Date(instant);
  const localDay = reportingDay(timeZone, date);
  return date.toLocaleString(undefined, {
    timeZone,
    ...(localDay !== day && { weekday: "short", month: "short", day: "numeric" }),
    ...(localDay.slice(0, 4) !== day.slice(0, 4) && { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

export function feedbackFor(snapshot: Priorities, timeZone: string, choice: Choice): Feedback | null {
  const { tuning, day } = snapshot;
  if (!tuning) return null;
  const guard = { day, revision: tuning.revision, timeZone };
  if (choice.action !== "compare") return { ...guard, ...choice };
  const question = tuning.question;
  if (!question || tuning.muted) return null;
  return { ...guard, ...choice, left: question.left.id, right: question.right.id };
}

const priorityKey = (timeZone: string) => ["planner", "priorities", timeZone] as const;

// A clock transition can reorder tasks at the same preference revision. A
// delayed poll from a previous day or older preference revision must not.
export function latestPriorities(current: Priorities | undefined, next: Priorities) {
  if (!current) return next;
  if (current.day !== next.day) return current.day > next.day ? current : next;
  if ((current.tuning?.revision ?? -1) > (next.tuning?.revision ?? -1)) return current;
  return next;
}

export function priorityQuery(timeZone: string) {
  return queryOptions({
    queryKey: priorityKey(timeZone),
    queryFn: async ({ signal, client, queryKey }) => {
      const { data } = await api.GET("/api/planning/priorities", {
        params: { query: { timeZone, tuning: "1" } }, signal,
      });
      if (!data) throw new Error("Priorities are unavailable.");
      return latestPriorities(client.getQueryData<Priorities>(queryKey), data);
    },
    refetchInterval: ({ state }) => state.status === "error" ? 60_000 :
      Math.max(1000, Math.min(60_000, (state.data?.nextChange ?? Infinity) - Date.now())),
  });
}

export async function applyPrioritySnapshot(client: QueryClient, timeZone: string, next: Priorities) {
  const queryKey = priorityKey(timeZone);
  // Also fence reads started by a task edit or refocus during the POST.
  await client.cancelQueries({ queryKey, exact: true });
  client.setQueryData<Priorities>(queryKey, previous => latestPriorities(previous, next));
}

export function isPreferenceConflict(error: unknown) {
  return error instanceof PlannerRequestError && error.status === 409;
}

export function priorityFeedbackMutation(client: QueryClient, timeZone: string) {
  return mutationOptions({
    scope: { id: "priority-feedback:" + timeZone },
    retry: false,
    mutationFn: async (body: Feedback) => {
      const { data } = await api.POST("/api/planning/priorities/feedback", { body });
      if (!data) throw new Error("Couldn’t save this preference.");
      return data;
    },
    onMutate: body => client.cancelQueries({ queryKey: priorityKey(body.timeZone), exact: true }),
    onSuccess: (data, body) => applyPrioritySnapshot(client, body.timeZone, data),
    onError: (error, body) => {
      if (isPreferenceConflict(error))
        return client.invalidateQueries({ queryKey: priorityKey(body.timeZone), exact: true });
    },
  });
}

export function usePriorityFeedback(timeZone: string) {
  const client = useQueryClient();
  return useMutation(priorityFeedbackMutation(client, timeZone));
}

export type FeedbackState = ReturnType<typeof usePriorityFeedback>;
