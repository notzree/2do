import { queryOptions } from "@tanstack/react-query";
import { api } from "./query.ts";

export const tagChoices = queryOptions({
  queryKey: ["planner", "tags"],
  staleTime: 60_000,
  queryFn: async ({ signal }) => (await api.GET("/api/planning/tags", { signal })).data ?? [],
});
