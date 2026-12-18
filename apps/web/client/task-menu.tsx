import type { ReactElement } from "react";
import { taskStatus, type Task } from "@2do/api/plan";
import {
  Bell, CalendarDays, Check, ChevronRight, Inbox, ListFilter, Maximize2, MessageSquarePlus,
} from "lucide-react";
import { quickDays, requestTaskMenu } from "./task-actions.ts";
import { isTaskInspectorShortcut } from "./commands.ts";
import { useOpenReminder } from "./item-reminder.tsx";
import { usePreferences } from "./preference-store.ts";
import { startTaskComment } from "./chats.ts";
import { statusIcons, statusLabels } from "./task-status.ts";
import type { Mutate } from "./use-plan.ts";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuIndicator,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "./ui/context-menu.tsx";

type Props = {
  task: Task;
  inspect: () => void;
  update: Mutate["updateTask"];
  busy: boolean;
};

export function InspectButton({ task, inspect }: Pick<Props, "task" | "inspect">) {
  return (
    <button
      type="button"
      className="hint-inspect"
      aria-label={"Inspect " + task.title}
      title="Open details (Ctrl+]) · Right-click for actions"
      onClick={inspect}
    >
      <Maximize2 size={15} aria-hidden="true" />
    </button>
  );
}

// Leave native text selection, spelling and paste actions available inside editors.
function preserveEditing(event: React.SyntheticEvent & { preventBaseUIHandler: () => void }) {
  if (
    event.target instanceof Element &&
    event.target.closest(
      'input:not([type="checkbox"]), textarea, select, [contenteditable="true"]:not(.ProseMirror)',
    )
  ) {
    event.preventBaseUIHandler();
    event.stopPropagation();
  }
}

function DayActions({ task, update, busy }: Omit<Props, "inspect">) {
  const days = quickDays(task, new Date());
  if (!days.length) return null;
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger disabled={busy}>
        <CalendarDays /> Move to <ChevronRight className="menu-end" />
      </ContextMenuSubTrigger>
      <ContextMenuContent label="Move task">
        {days.map(({ label, date }) => (
          <ContextMenuItem key={label} disabled={busy} onClick={() => {
            if (!busy) void update(task.id, {
              revision: task.revision,
              schedule: date ? { type: "day", date } : null,
            });
          }}>
            {date ? <CalendarDays /> : <Inbox />} {label}
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenuSub>
  );
}

export function TaskMenu({
  task,
  inspect,
  update,
  busy,
  children,
}: Props & { children: ReactElement }) {
  const remind = useOpenReminder();
  // Let the menu restore focus before handing it to another destination.
  const comment = () => startTaskComment(task.id, task.title);
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={children}
        data-task-actions={task.id}
        onKeyDown={(event) => {
          const target = event.target;
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.metaKey || event.altKey ||
            !(target instanceof Element) || target.closest("[data-task-actions]") !== event.currentTarget ||
            target.closest('input:not([type="checkbox"]), textarea, select, [role=menu], [role=dialog], dialog, [contenteditable=true]:not(.ProseMirror)')) return;
          const menu = event.key === "F10" && event.shiftKey && !event.ctrlKey;
          if (!menu && !usePreferences.getState().keysEnabled) return;
          const open = isTaskInspectorShortcut(event.nativeEvent);
          const reminder = event.key === "r" && !event.ctrlKey && !event.shiftKey && task.status === "planned";
          if (!open && !reminder && !menu) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          if (menu) requestTaskMenu(event.currentTarget);
          else if (open) inspect();
          else remind(task);
        }}
        onContextMenu={preserveEditing}
        onTouchStart={preserveEditing}
      />
      <ContextMenuContent label={"Actions for " + task.title}>
        <ContextMenuItem onClick={() => requestAnimationFrame(inspect)}>
          <Maximize2 />
          Open {task.kind === "event" ? "event" : "task"}
          <kbd className="menu-end">Ctrl ]</kbd>
        </ContextMenuItem>
        {task.status === "planned" && (
          <ContextMenuItem onClick={() => requestAnimationFrame(() => remind(task))}>
            <Bell /> Remind me <kbd className="menu-end">r</kbd>
          </ContextMenuItem>
        )}
        <ContextMenuItem onClick={() => requestAnimationFrame(comment)}>
          <MessageSquarePlus />
          Add comment
        </ContextMenuItem>
        {task.kind === "task" && (
          <>
            <ContextMenuSeparator />
            <DayActions task={task} update={update} busy={busy} />
            <ContextMenuSub>
              <ContextMenuSubTrigger disabled={busy}>
                <ListFilter />
                Status <small>{statusLabels[task.status]}</small>
                <ChevronRight className="menu-end" />
              </ContextMenuSubTrigger>
              <ContextMenuContent label="Task status">
                <ContextMenuRadioGroup
                  value={task.status}
                  onValueChange={(value) => {
                    const status = taskStatus.parse(value);
                    if (!busy && status !== task.status)
                      void update(task.id, { revision: task.revision, status });
                  }}
                >
                  {taskStatus.options.map((status) => {
                    const Icon = statusIcons[status];
                    return (
                      <ContextMenuRadioItem
                        key={status}
                        value={status}
                        disabled={busy}
                        closeOnClick
                      >
                        <Icon />
                        {statusLabels[status]}
                        <ContextMenuIndicator className="menu-end">
                          <Check />
                        </ContextMenuIndicator>
                      </ContextMenuRadioItem>
                    );
                  })}
                </ContextMenuRadioGroup>
              </ContextMenuContent>
            </ContextMenuSub>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
