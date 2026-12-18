import { taskObservationsHeader } from "@2do/api/plugin-reports";
import { activePlanRevision, refreshObservedPlan, refreshPlannerChange, type PlannerChange } from "./planner-cache.ts";
import { queryOptions, skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { plan } from "@2do/api/plan";
import { planWindow, type PlanWindowQuery } from "@2do/api/planning";
import type { components } from "./openapi.d.ts";
import { api, planKey } from "./query.ts";
import { deleteNotebookTask } from "./day-buffer.ts";

export type Mutate = ReturnType<typeof usePlan>["mutate"];

type Write = { change: PlannerChange; execute: () => Promise<{ response: Response } | void> };

export const planQuery = queryOptions({
	queryKey: planKey,
	queryFn: async ({ signal }) => plan.parse((await api.GET("/api/tasks", { signal })).data),
});

export function windowQuery(range?: PlanWindowQuery) {
	return queryOptions({
		queryKey: [...planKey, "window", range] as const,
		gcTime: 60_000,
		queryFn: range ? async ({ signal, client }) => {
			const response = await api.POST("/api/planning/window", { params: { query: range }, signal });
			const window = planWindow.parse(response.data);
			// Visiting a future week may have created repeat occurrences.
			const full = client.getQueryData(planQuery.queryKey);
			if (full && full.revision < window.revision)
				void client.invalidateQueries({ queryKey: planKey, exact: true });
			return window;
		} : skipToken,
	});
}

export function usePlan(full = true, range?: PlanWindowQuery) {
	const client = useQueryClient();
	const pendingDeletes = useRef(new Map<string, Promise<boolean>>());
	const query = useQuery({ ...planQuery, enabled: full });
	const projection = useQuery(windowQuery(range));
	const current = (full ? query.data : undefined) ?? projection.data;
	useQuery({
		queryKey: ["planner", "revision"],
		enabled: !!current,
		initialData: 0,
		refetchInterval: 60_000,
		queryFn: async ({ signal }) => {
			const { data } = await api.GET("/api/plan/revision", { signal });
			if (data && data.revision > activePlanRevision(client)) await refreshObservedPlan(client);
			return data?.revision ?? 0;
		},
	});
	const mutation = useMutation({
		scope: { id: "planner-writes" },
		mutationFn: ({ execute }: Write) => execute(),
		onSettled: (result, error, { change }) => {
			const measured = change.kind === "delete" ||
				(change.kind === "update" && result?.response.headers.get(taskObservationsHeader) !== "0");
			return Promise.all([
				refreshPlannerChange(client, change, measured),
				// An interrupted DELETE can lose its page receipt.
				change.kind === "delete" && error && client.invalidateQueries({ queryKey: ["planner", "day"] }),
			]);
		},
	});
	async function run(change: PlannerChange, execute: Write["execute"]) {
		try {
			await mutation.mutateAsync({ change, execute });
			return true;
		} catch {
			return false;
		}
	}
	const latestEdgeRevision = () => {
		const latest = client.getQueryData(planQuery.queryKey) ?? current;
		return latest ? { expectedRevision: String(latest.revision) } : undefined;
	};
	return {
		data: current,
		windowPlan: projection.data,
		fullPlan: full ? query.data : undefined,
		error: (mutation.error ?? (full ? query.error : null) ?? projection.error)?.message ?? "",
		busy: mutation.isPending,
		mutate: {
			createTask: (body: components["schemas"]["CreateTask"]) =>
				run({ kind: "create", id: body.id }, () => api.POST("/api/tasks", { body })),
			updateTask: (id: string, body: components["schemas"]["PatchTask"]) =>
				run({ kind: "update", id, completing: body.completed === true || body.status === "completed" }, () => api.PATCH("/api/tasks/{id}", { params: { path: { id } }, body })),
			deleteTask: (id: string) => {
				const pending = pendingDeletes.current.get(id);
				if (pending) return pending;
				const expectedRevision = current?.tasks.find((task) => task.id === id)?.revision;
				const result = run({ kind: "delete", id }, () => deleteNotebookTask(id, expectedRevision)).finally(() => pendingDeletes.current.delete(id));
				pendingDeletes.current.set(id, result);
				return result;
			},
			addDependency: (from: string, to: string) =>
				run({ kind: "dependency" }, () => api.PUT("/api/dependencies/{from}/{to}", { params: { path: { from, to }, query: latestEdgeRevision() } })),
			removeDependency: (from: string, to: string) =>
				run({ kind: "dependency" }, () => api.DELETE("/api/dependencies/{from}/{to}", { params: { path: { from, to }, query: latestEdgeRevision() } })),
		},
	};
}

export function useCalendarRange(from:string,to:string,active:boolean){
  const client=useQueryClient();
  useQuery({queryKey:["planner","calendar-range",from,to],enabled:active,staleTime:60_000,queryFn:async({signal})=>{
    const {data}=await api.POST("/api/planning/calendar-range",{params:{query:{from,to}},signal});
    const cached=client.getQueryData<ReturnType<typeof plan.parse>>(planKey);
    if(data && (!cached || data.revision>cached.revision))await client.invalidateQueries({queryKey:planKey});
    return data?.revision??0;
  }});
}
