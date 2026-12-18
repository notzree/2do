import type { Plan } from "../interfaces/plan.ts";

export function orderedPlan({ tasks, edges, revision }: Plan): Plan {
  const successors = new Map<string, string[]>();
  const indegree = new Map(tasks.map((t) => [t.id, 0]));
  const byId = new Map(tasks.map((t) => [t.id, t]));
  for (const { from, to } of edges) {
    const children = successors.get(from) ?? [];
    children.push(to);
    successors.set(from, children);
    indegree.set(to, indegree.get(to)! + 1);
  }
  const ordered = tasks.filter((t) => indegree.get(t.id) === 0);
  for (const current of ordered) {
    for (const next of successors.get(current.id) ?? []) {
      const remaining = indegree.get(next)! - 1;
      indegree.set(next, remaining);
      if (remaining === 0) ordered.push(byId.get(next)!);
    }
  }
  if (ordered.length !== tasks.length) throw new Error("Stored plan contains a cycle");
  return { revision, tasks: ordered, edges };
}
