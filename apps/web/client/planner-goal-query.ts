import { capturePollInterval } from "./task-polling.ts";
import { queryOptions, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { plannerGoal, type PlannerGoal, type GoalChange } from "@2do/api/goals";
import { api } from "./query.ts";

export const plannerGoalsQuery = queryOptions({
  queryKey: ["planner", "reports", "planner-goals"],
  queryFn: async ({ signal }) =>
    plannerGoal.array().parse((await api.GET("/api/planner-goals", { signal })).data),
  refetchInterval: ({state}) => capturePollInterval(state.data, state.status === "error"),
});

export async function saveGoalResponse(client: QueryClient, updated: PlannerGoal) {
  // The endpoint returns the full updated goal, including evidence and links.
  // Discard a stale poll without re-reading every goal after each check-in.
  await client.cancelQueries({ queryKey: plannerGoalsQuery.queryKey });
  client.setQueryData(plannerGoalsQuery.queryKey, old => {
    if (!old) return old;
    if (!old.some(goal => goal.id === updated.id)) return [updated, ...old];
    return old.map(goal => goal.id === updated.id ? updated : goal);
  });
  await Promise.all([
    !client.getQueryData(plannerGoalsQuery.queryKey) &&
      client.invalidateQueries({ queryKey: plannerGoalsQuery.queryKey }),
    client.invalidateQueries({ queryKey: ["planner", "reports", "goal-progress", updated.id] }),
    client.invalidateQueries({ queryKey: ["planner", "priorities"] }),
    client.invalidateQueries({ queryKey: ["planner", "overview"] }),
    client.invalidateQueries({ queryKey: ["planner", "overview-goals"] }),
    updated.dailyMetric && client.invalidateQueries({ queryKey: ["planner", "reports", "goals"] }),
    updated.dailyMetric && client.invalidateQueries({ queryKey: ["planner", "reports", "history"] }),
  ]);
}

export function useGoalChange(goal: PlannerGoal) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (change: GoalChange) =>
      plannerGoal.parse((await api.PATCH("/api/planner-goals/{id}", {
        params: { path: { id: goal.id } },
        body: { revision: goal.revision, change },
      })).data),
    onSuccess: updated => saveGoalResponse(client, updated),
    onError: () => client.invalidateQueries({ queryKey: plannerGoalsQuery.queryKey }),
  });
}

export type GoalMutation = ReturnType<typeof useGoalChange>;
