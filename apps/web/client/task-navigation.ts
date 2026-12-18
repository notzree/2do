import { useCallback, useEffect, useRef, useState } from "react";
import { taskId } from "@2do/api/plan";

type TaskRoute = { id: string; graph: boolean };

export function taskRoute(url: URL): TaskRoute | null {
  if (/^\/app\/(agents|settings)(?:\/|$)/.test(url.pathname)) return null;
  const id = taskId.safeParse(url.searchParams.get("task"));
  return id.success ? { id: id.data, graph: url.searchParams.get("graph") === "1" } : null;
}

// Keep the exact notebook, filter and day in a shareable task link. A notification
// can take the user straight here without loading any underlying notebook editors.
export function taskHref(url: URL, route: TaskRoute | null) {
  const next = new URL(url);
  if (route) next.searchParams.set("task", route.id);
  else next.searchParams.delete("task");
  if (route?.graph) next.searchParams.set("graph", "1");
  else next.searchParams.delete("graph");
  return next.pathname + next.search + next.hash;
}

type Destination = TaskRoute & { preserveWorkspace?: boolean };
type Origin = { href: string; target: HTMLElement | null };

function restoreFocus(origin: Origin) {
  if (location.href !== origin.href) return;
  const target =
    origin.target?.isConnected && origin.target.getClientRects().length
      ? origin.target
      : document.querySelector<HTMLElement>("main");
  if (target?.matches(".ProseMirror")) target.dispatchEvent(new Event("notebook-refocus"));
  else target?.focus({ preventScroll: true });
}

export function useTaskView() {
  const [current, setCurrent] = useState<Destination | null>(() =>
    taskRoute(new URL(location.href)),
  );
  const origin = useRef<Origin | null>(null);

  const sync = useCallback(() => {
    const next = taskRoute(new URL(location.href));
    const source = origin.current;
    setCurrent(next && { ...next, preserveWorkspace: !!source });
    if (!next && source) {
      origin.current = null;
      requestAnimationFrame(() => restoreFocus(source));
    }
  }, []);
  useEffect(() => {
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [sync]);

  function open(id: string, graph = false) {
    const url = new URL(location.href);
    const href = taskHref(url, { id, graph });
    if (taskRoute(url)) {
      // Exploring a graph is one trip away from the notebook, even after
      // selecting several related tasks.
      history.replaceState(history.state, "", href);
    } else {
      const target = document.activeElement;
      origin.current = {
        href: url.href,
        target: target instanceof HTMLElement && target !== document.body ? target : null,
      };
      history.pushState({ taskReturn: taskHref(url, null) }, "", href);
    }
    sync();
  }

  function close() {
    const url = new URL(location.href);
    if (taskRoute(url)?.id !== current?.id) return;
    const back = taskHref(url, null);
    if (history.state?.taskReturn === back) history.back();
    else {
      history.replaceState(null, "", back);
      sync();
    }
  }

  // A deliberate sidebar or palette navigation chooses a new destination.
  function leave() {
    origin.current = null;
    setCurrent(null);
  }

  return { current, open, close, leave };
}
