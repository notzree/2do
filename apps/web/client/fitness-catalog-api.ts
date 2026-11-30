import { useQuery } from "@tanstack/react-query";
import {
  fitnessCatalog,
  type ChangeFitnessMapping,
  type CreateFitnessActivity,
} from "@2do/api/fitness-catalog";
import { api } from "./query.ts";

export const fitnessCatalogKey = ["planner", "fitness-catalog"] as const;

export function useFitnessCatalog() {
  return useQuery({
    queryKey: fitnessCatalogKey,
    queryFn: async ({ signal }) =>
      fitnessCatalog.parse((await api.GET("/api/fitness/catalog", { signal })).data),
  });
}
export async function addFitnessActivity(input: CreateFitnessActivity) {
  await api.POST("/api/fitness/catalog/activities", { body: input });
}
export async function changeFitnessMapping(input: ChangeFitnessMapping) {
  await api.PUT("/api/fitness/catalog/mapping", { body: input });
}
