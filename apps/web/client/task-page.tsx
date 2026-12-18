import { lazy, Suspense, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Plan, Task } from "@2do/api/plan";
import type { Mutate } from "./use-plan.ts";
import { ErrorBoundary } from "./error-boundary.tsx";
import { ArrowLeft, Check, Link2, Sparkles } from "lucide-react";
import { Button } from "./ui/button.tsx";
import { useOpenReminder } from "./item-reminder.tsx";
import { usePreferences } from "./preference-store.ts";
import "./task-page.css";

function CopyTaskLink() {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }
  return (
    <>
      {status === "failed" && <small role="alert">Copy the page URL instead.</small>}
      <Button
        variant="ghost"
        size="xs"
        onClick={copy}
        onBlur={() => setStatus("idle")}
        aria-label="Copy task link"
        title="Copy task link"
      >
        {status === "copied" ? <Check /> : <Link2 />}
        <span role="status">{status === "copied" ? "Copied" : "Copy link"}</span>
      </Button>
    </>
  );
}

export function TaskPage({
  task,
  close,
  openChat,
  children,
}: {
  task?: Task;
  close: () => void;
  openChat: () => void;
  children: ReactNode;
}) {
  const surface = useRef<HTMLElement>(null);
  const remind = useOpenReminder();
  useLayoutEffect(() => {
    surface.current?.focus({ preventScroll: true });
  }, []);
  return (
    <main
      id="task-inspector"
      className="task-inspector"
      ref={surface}
      aria-label={task ? "Details for " + task.title : "Task details"}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (
          (event.key !== "Escape" && event.key !== "r") ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          document.querySelector('dialog[open], [role="menu"], [role="dialog"]') ||
          !(event.target instanceof HTMLElement) ||
          !event.currentTarget.contains(event.target)
        )
          return;
        const field = event.target.closest(
          "input, textarea, select, [contenteditable=true], [role=spinbutton]",
        );
        if (event.key === "r") {
          if (
            field ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            event.repeat ||
            event.target.closest("[data-task-actions]") ||
            task?.status !== "planned" ||
            !usePreferences.getState().keysEnabled
          )
            return;
          event.preventDefault();
          remind(task);
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (field) event.currentTarget.focus({ preventScroll: true });
        else close();
      }}
    >
      <header className="task-page-bar">
        <Button variant="ghost" size="xs" onClick={close} title="Back to planner (Esc)">
          <ArrowLeft /> Back <kbd>Esc</kbd>
        </Button>
        {task && (
          <>
            <CopyTaskLink />
            <Button variant="ghost" size="xs" onClick={openChat} data-chat-launch>
              <Sparkles /> Quick chat
            </Button>
          </>
        )}
      </header>
      <div className="inspector-body">{children}</div>
    </main>
  );
}

const TaskContent = lazy(() =>
  import("./task-dialog.tsx").then((m) => ({ default: m.TaskContent })),
);

export function FocusedTask({
  route,
  plan,
  open,
  close,
  openChat,
  ...rest
}: {
  route: { id: string; graph: boolean };
  plan?: Plan;
  open: (id: string, graph?: boolean) => void;
  close: () => void;
  openChat: () => void;
  openPlugins: () => void;
  mutate: Mutate;
  busy: boolean;
  error: string;
  day: string;
}) {
  const { id, graph } = route;
  const task = plan?.tasks.find((item) => item.id === id);
  // Start loading the inspector module and full graph in parallel.
  return (
    <TaskPage task={task} close={close} openChat={openChat}>
      <ErrorBoundary label="Task details" resetKey={id}>
        <Suspense fallback={<p role="status">Opening task…</p>}>
          <TaskContent
            plan={plan}
            task={task}
            graph={graph}
            close={close}
            showGraph={(selected) => open(id, selected)}
            select={(selected) => open(selected, graph)}
            {...rest}
          />
        </Suspense>
      </ErrorBoundary>
    </TaskPage>
  );
}
