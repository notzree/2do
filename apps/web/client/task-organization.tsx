import { useState } from "react";
import { Hash } from "lucide-react";
import type { Task } from "@2do/api/plan";
import type { Mutate } from "./use-plan.ts";
import { TaskGoalLinks } from "./planner-goals.tsx";
import { TagPicker } from "./tag-picker.tsx";

type Props = { task: Task; update: Mutate["updateTask"]; busy: boolean };

export function TaskOrganization({ task, update, busy }: Props) {
  const [failed, setFailed] = useState(false);
  async function save(tags: string[]) {
    setFailed(!(await update(task.id, { revision: task.revision, tags })));
  }
  return (
    <>
      <section className="task-organization" aria-label="Tags">
        <h3>
          <Hash size={15} aria-hidden="true" /> Tags
        </h3>
        <TagPicker
          value={task.tags ?? []}
          onChange={save}
          disabled={busy}
          inferred={task.inferredTags}
        />
        {failed && <small role="alert">Couldn't save tags. Check the latest task and retry.</small>}
      </section>
      {task.kind === "task" && <TaskGoalLinks taskId={task.id} />}
    </>
  );
}
