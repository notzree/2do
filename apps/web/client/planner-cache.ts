import type { QueryClient } from "@tanstack/react-query";
import type { Plan } from "@2do/api/plan";
import { planKey } from "./query.ts";

export const reviewKey = ["planner", "review"] as const;

// A planner may have the bounded notebook and the full task picker open
// simultaneously. Both need to observe writes from classification and sync.
export function activePlanRevision(client: QueryClient) {
  let revision = Infinity;
  for (const [, plan] of client.getQueriesData<Plan>({ queryKey: planKey, type: "active" }))
    if (plan) revision = Math.min(revision, plan.revision);
  return revision;
}

const projections = new Set([
  "tasks", "tags", "priorities", "habits", "overview", "overview-goals", "reminders", "calendar-change",
]);

// A later model result or an external update can affect several views of the
// same item. Mark cached projections stale together and refetch only active ones.
export function refreshObservedPlan(client: QueryClient) {
  return client.invalidateQueries({
    queryKey: ["planner"],
    predicate: ({ queryKey: [, resource] }) =>
      resource === "reports" || projections.has(String(resource)),
  }, { cancelRefetch: false });
}

function cachedTasks(client: QueryClient) {
  const tasks = new Map<string, Plan["tasks"][number]>();
  for (const [, plan] of client.getQueriesData<Plan>({ queryKey: planKey }))
    for (const task of plan?.tasks ?? []) {
      const known = tasks.get(task.id);
      if (!known || task.revision > known.revision) tasks.set(task.id, task);
    }
  return tasks.values();
}

export type PlannerChange =
  | { kind: "dependency" }
  | { kind: "create"; id?: string }
  | { kind: "update"; id: string; completing?: boolean }
  | { kind: "delete" | "reviewSchedule"; id: string };

// Review responses include task titles, and recent decisions include a revision-based
// undo flag. A delete also reparents children and advances their task revisions.
export function refreshPlannerChange(client: QueryClient, change: PlannerChange, measured: boolean) {
  if (change.kind === "dependency") return Promise.all([
    client.invalidateQueries({ queryKey: planKey }),
    client.invalidateQueries({ queryKey: ["planner", "priorities"] }),
  ]);

  const ids = new Set<string>();
  if (change.id) ids.add(change.id);
  if (change.kind === "delete" || change.kind === "update") {
    const children = new Map<string, string[]>();
    for (const task of cachedTasks(client)) {
      if (change.kind === "update" && change.completing && task.parentId) {
        const siblings = children.get(task.parentId) ?? [];
        siblings.push(task.id);
        children.set(task.parentId, siblings);
      }
      if ((change.kind === "delete" && task.parentId === change.id) || task.deadlineEventId === change.id) ids.add(task.id);
    }
    if (children.has(change.id)) {
      // A child may have observations even when the parent has none.
      measured = true;
      const pending = new Set([change.id]);
      for (const id of pending) {
        for (const child of children.get(id) ?? []) {
          pending.add(child);
          ids.add(child);
        }
      }
    }
  }
  return client.invalidateQueries({
    queryKey: ["planner"],
    predicate: ({ queryKey: [, resource, key], state }) => {
      if (projections.has(String(resource))) return true;
      switch (resource) {
        case "details": return typeof key === "string" && ids.has(key);
        case "summaries": return Array.isArray(key) && key.some((id) => ids.has(id));
        case "capture": return key === change.id && (change.kind === "create" || change.kind === "delete");
        case "reports": return key === "planner-goals" || measured && (key === "series" || key === "history");
        case "review":
          if (change.kind === "reviewSchedule" || change.kind === "delete") return true;
          if (change.kind !== "update") return false;
          return !Array.isArray(state.data) || state.fetchStatus === "fetching" ||
            state.data.some((proposal: { taskId: string }) => ids.has(proposal.taskId));
        default: return false;
      }
    },
  });
}
