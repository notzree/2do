import { TaskCheckbox } from "./task-status-picker.tsx";
import { TaskMenu } from "./task-menu.tsx";
import { Subtasks } from "./subtasks.tsx";
import { useContext, useState } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { GripVertical } from "lucide-react";
import type { Task } from "@2do/api/plan";
import { NotebookReferences } from "./notebook-reference-context.ts";
import { TaskList, type ListActions } from "./agenda.tsx";
import { DependencyGraph } from "./graph.tsx";
import { GoalReference } from "./planner-goals.tsx";
import { timeRange, dueLabel, isCarryoverShadow } from "./calendar.ts";
import { CarryoverShadow } from "./carryover-shadow.tsx";
import { TaskTitle } from "./task-title.tsx";
import { TaskHints } from "./task-hints.tsx";

function GraphEmbed({ task, actions }: { task: Task; actions: ListActions }) {
  const [focus, setFocus] = useState<string>();
  return (
    <DependencyGraph
      plan={actions.plan}
      task={actions.plan.tasks.find((t) => t.id === focus) ?? task}
      select={setFocus}
      inline
    />
  );
}

function EmbeddedTask({
  task,
  actions,
  nested,
}: {
  task: Task;
  actions: ListActions;
  nested: Map<string, Task[]>;
}) {
  const id = task.id;
  const children = actions.plan.tasks.filter((child) => child.parentId === id);
  const nestedIds = new Set(nested.get(id)?.map((child) => child.id));
  return (
    <TaskHints
      task={task}
      update={actions.mutate.updateTask}
      busy={actions.busy}
      outline={
        nested.has(id) ? (
          <TaskList tasks={nested.get(id)!} {...actions} embeddedParent={id} />
        ) : null
      }
      subtasks={children}
      checklist={
        task.kind === "task" && (
          <Subtasks
            key={task.id}
            parent={task}
            mutate={actions.mutate}
            busy={actions.busy}
            tasks={children.filter((child) => !nestedIds.has(child.id))}
            inspect={actions.open}
          />
        )
      }
      inspect={() => actions.open(task)}
      meta={[timeRange(task), dueLabel(task)].filter(Boolean).join(" · ")}
      title={
        <TaskTitle
          task={task}
          update={actions.mutate.updateTask}
          className={"embed-title" + (task.completed ? " done" : "")}
        />
      }
    />
  );
}

export function NotebookReference({ node, selected }: NodeViewProps) {
  const context = useContext(NotebookReferences);
  if (!context) throw new Error("Missing notebook reference context");
  const { actions, buffer, nested } = context;
  const id: string = node.attrs.id;
  if (node.type.name === "goalRef")
    return (
      <NodeViewWrapper contentEditable={false} className="embedded goalRef">
        <GoalReference id={id} />
      </NodeViewWrapper>
    );
  const task = actions.plan.tasks.find((item) => item.id === id);
  const shadow = task && isCarryoverShadow(task, buffer.date);
  let content;
  if (!task) {
    content = (
      <>
        <input type="checkbox" disabled aria-label="Toggle task completion" />
        <div className="embed-copy">
          <span className="pending-title">{buffer.taskTitle(id) ?? "Unavailable task"}</span>
        </div>
      </>
    );
  } else if (node.type.name === "graphRef") {
    content = <GraphEmbed key={task.id} task={task} actions={actions} />;
  } else if (shadow) {
    content = <CarryoverShadow task={task} day={buffer.date} />;
  } else {
    content = (
      <>
        <TaskCheckbox task={task} busy={actions.busy} update={actions.mutate.updateTask} />
        <div className="embed-copy">
          <EmbeddedTask task={task} actions={actions} nested={nested} />
        </div>
      </>
    );
  }
  const row = (
    <NodeViewWrapper
      contentEditable={false}
      className={`embedded ${node.type.name}`}
      data-ref={node.type.name}
      data-id={id}
      data-node-selected={selected || undefined}
    >
      <span className="embed-grip" data-drag-handle title="Drag to reorder">
        <GripVertical size={14} />
      </span>
      {content}
    </NodeViewWrapper>
  );
  if (!task || node.type.name !== "taskRef" || shadow) return row;
  return (
    <TaskMenu
      task={task}
      inspect={() => actions.open(task)}
      update={actions.mutate.updateTask}
      busy={actions.busy}
    >
      {row}
    </TaskMenu>
  );
}
