import { Combobox } from "@base-ui/react/combobox";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { CornerDownLeft, Search } from "lucide-react";
import { taskSearchResult, type Task } from "@2do/api/plan";
import type { PlannerGoal } from "@2do/api/goals";
import { availableGoalTasks, type GoalRole } from "./goal-model.ts";
import type { GoalMutation } from "./planner-goal-query.ts";
import { api } from "./query.ts";
import { Modal } from "./modal.tsx";
import { statusIcons, statusLabels } from "./task-status.ts";
import { Button } from "./ui/button.tsx";
import "./goal-forms.css";

export function useGoalTaskSearch(text: string) {
  const title = text.trim();
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timeout = window.setTimeout(() => setSettled(title), 180);
    return () => window.clearTimeout(timeout);
  }, [title]);
  const searching = !!title && title === settled;
  const result = useInfiniteQuery({
    queryKey: ["planner", "goal-task-search", settled],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => taskSearchResult.parse((await api.POST("/api/tasks/search", {
      body: { title: settled, limit: 12, ...(pageParam && { after: pageParam }) }, signal,
    })).data),
    getNextPageParam: page => page.nextCursor ?? undefined,
    enabled: searching,
    staleTime: 10_000,
    gcTime: 60_000,
  });
  return {
    result,
    searching,
    waiting: !!title && (!searching || result.isPending),
    tasks: searching ? result.data?.pages.flatMap(page => page.tasks) ?? [] : [],
  };
}

export default function GoalTaskSearch({ goal, change, close }: {
  goal: PlannerGoal; change: GoalMutation; close: () => void;
}) {
  const [text, setText] = useState("");
  const [role, setRole] = useState<GoalRole>("contributes");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const { result, tasks, waiting, searching } = useGoalTaskSearch(text);
  const matches = availableGoalTasks(tasks, goal.links);
  function link(item: Task | null) {
    if (!item || !searching || change.isPending || !matches.some(t => t.id === item.id)) return;
    change.mutate({ action: "link", taskId: item.id, role }, { onSuccess: close });
  }
  return (
    <Modal title="Link a task" className="goal-dialog goal-link-dialog" close={close}>
      <div className="goal-form">
        <fieldset className="goal-method" disabled={change.isPending}>
          <legend>How does this task support your goal?</legend>
          <div className="goal-choices">
            {(["contributes", "satisfies"] as const).map(value => <label key={value}>
              <input name="role" type="radio" checked={role === value} onChange={() => setRole(value)} />
              <span>{value === "contributes" ? "Contributes" : "Completes goal"}</span>
            </label>)}
          </div>
          {role === "satisfies" && <small>A completed task will mark this goal achieved.</small>}
        </fieldset>
        <Combobox.Root<Task> items={matches} filter={null} inline open autoHighlight
          disabled={change.isPending} inputValue={text} onInputValueChange={setText}
          itemToStringValue={task => task.id} itemToStringLabel={task => task.title} onValueChange={link}>
          <div className="goal-search-input">
            <Search size={16} />
            <Combobox.Input ref={input} maxLength={240} aria-label="Find a task to link" placeholder="Search tasks by title…" />
          </div>
          {waiting && <p role="status">Searching…</p>}
          {searching && result.error && <p role="alert">{result.error.message} <Button size="xs" onClick={() => void result.refetch()}>Retry</Button></p>}
          <Combobox.List className="goal-search-list" aria-label="Matching tasks">
            {(item: Task) => {
              const Icon = statusIcons[item.status];
              return <Combobox.Item key={item.id} value={item} className="goal-search-item">
                <Icon size={16} aria-hidden="true" />
                <span>{item.title}<small>{[statusLabels[item.status], item.currentDay, ...item.tags ?? []].filter(Boolean).join(" · ")}</small></span>
                <CornerDownLeft size={15} aria-hidden="true" />
              </Combobox.Item>;
            }}
          </Combobox.List>
        </Combobox.Root>
        {searching && !waiting && !result.error && !matches.length &&
          <p role="status">{result.hasNextPage ? "No unlinked tasks on this page." : "No matching tasks to link."}</p>}
        {searching && result.hasNextPage && <Button variant="ghost" size="xs" disabled={result.isFetchingNextPage}
          onClick={() => void result.fetchNextPage()}>{result.isFetchingNextPage ? "Loading…" : "More tasks"}</Button>}
        {change.error && <p role="alert">{change.error.message}</p>}
      </div>
    </Modal>
  );
}
