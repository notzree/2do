import { queryOptions } from "@tanstack/react-query";
import { plannerGoal } from "@2do/api/goals";
import { api } from "./query.ts";

export const plannerGoalsQuery = queryOptions({
  queryKey: ["planner", "reports", "planner-goals"],
  queryFn: async ({ signal }) =>
    plannerGoal.array().parse((await api.GET("/api/planner-goals", { signal })).data),
});
