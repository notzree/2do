import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { ChevronDown, ChevronUp } from "lucide-react";
import { dayKey, formatDate } from "./calendar.ts";
import { pageQuery, queryClient } from "./query.ts";
import { windowQuery } from "./use-plan.ts";
import { stepNotebookSurface } from "./notebook-focus.ts";
import {
  adjacentWeek,
  daysInWeek,
  extendWeeks,
  localDay,
  visibleWeek,
  windowRange,
  type Direction,
} from "./week-window.ts";
import "./week-stream.css";

type Props = {
  weeks: string[];
  active: string;
  paused: boolean;
  filtered: boolean;
  timeZone: string;
  change: (weeks: string[]) => void;
  select: (day: Date) => void;
  children: (week: Date[]) => ReactNode;
};
type Pending = {
  direction: Direction;
  origin?: HTMLElement;
  jump?: boolean;
  pull: number;
};
type Position = Pending & { element?: HTMLElement; top: number; added: string };
type Status = { key: string; direction: Direction; error?: string };
const range = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function WeekLoading({ days }: { days: Date[] }) {
  // Begin downloading the editor while requests for the notebook are in
  // flight. The normal Suspense boundary handles any import failures.
  useEffect(() => {
    void import("./day-editor.tsx").catch(() => {});
  }, []);
  return (
    <div className="week-loading" role="status" aria-label="Opening day editors">
      {days.map((day) => (
        <div key={dayKey(day)} aria-hidden="true">
          <span>{formatDate(day, { weekday: "long" })}</span>
        </div>
      ))}
    </div>
  );
}

function weekLabel(days: Date[]) {
  return range.formatRange(days[0], days[6]);
}
function sections(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(":scope > [data-notebook-week]"));
}

// The newly mounted editor may still be restoring its browser draft. Resume
// the original j/k once, and only if the user hasn't focused something else.
function continueMotion(
  root: HTMLElement,
  origin: HTMLElement,
  direction: Direction,
  added: string,
) {
  let frame = 0;
  const key = dayKey(daysInWeek(added)[direction === 1 ? 0 : 6]);
  const observer = new MutationObserver(schedule);
  function schedule() {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (document.activeElement !== origin) return observer.disconnect();
        const sheet = root.querySelector(`[data-day="${key}"]`);
        if (!sheet?.querySelector(".ProseMirror")) return;
        observer.disconnect();
        stepNotebookSurface(origin, direction);
      });
  }
  observer.observe(root, { childList: true, subtree: true });
  schedule();
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}

function Edge({
  direction,
  date,
  state,
  load,
}: {
  direction: Direction;
  date: string;
  state?: Status;
  load: () => void;
}) {
  const Icon = direction === 1 ? ChevronDown : ChevronUp;
  const label = weekLabel(daysInWeek(date));
  if (direction === -1 && !state) return null;
  return (
    <div className="week-edge" data-side={direction === 1 ? "next" : "previous"}>
      {state?.error && <small role="alert">{state.error}</small>}
      <button
        type="button"
        disabled={!!state && !state.error}
        aria-label={state?.error ? "Retry loading " + label : "Load " + label}
        onClick={load}
      >
        <Icon size={14} aria-hidden="true" />
        {state ? state.error ? "Retry" : <span role="status">Opening {label}…</span> : label}
      </button>
    </div>
  );
}

export function WeekStream({
  weeks,
  active,
  paused,
  filtered,
  timeZone,
  change,
  select,
  children,
}: Props) {
  const root = useRef<HTMLDivElement>(null);
  const pending = useRef<Pending | null>(null);
  const position = useRef<Position | null>(null);
  const y = useRef(0);
  const [status, setStatus] = useState<Status>();
  const key = weeks.join("/");
  const state = status?.key === key ? status : undefined;
  const previous = adjacentWeek(weeks, -1);
  const next = adjacentWeek(weeks, 1);

  async function extend(direction: Direction, origin?: HTMLElement, jump = false, pull = 0) {
    const added = adjacentWeek(weeks, direction);
    if (
      paused ||
      !added ||
      !root.current ||
      (state?.direction === direction && state.error && !jump && !origin)
    )
      return;
    if (pending.current) {
      if (pending.current.direction === direction) {
        if (origin) pending.current.origin = origin;
        if (jump) pending.current.jump = true;
        pending.current.pull += pull;
        return;
      }
      // A rapid reversal should supersede a prefetch, but navigation
      // driven by the keyboard takes priority over incidental scrolling.
      if (!origin && !jump && (pending.current.origin || pending.current.jump)) return;
    }
    const token: Pending = { direction, origin, jump, pull };
    pending.current = token;
    setStatus({ key, direction });
    const extended = extendWeeks(weeks, direction);
    try {
      // Fetch before rotating. Failed reads leave the current editors in
      // place and only the missing week requests notebook documents.
      await Promise.all([
        queryClient.fetchQuery(windowQuery(windowRange(extended, timeZone))),
        ...daysInWeek(added).map((day) => queryClient.fetchQuery(pageQuery(dayKey(day)))),
      ]);
      if (pending.current !== token || !root.current) return;
      const retainedKeys = new Set(extended);
      const retained = sections(root.current).filter((section) =>
        retainedKeys.has(section.dataset.notebookWeek!),
      );
      const element =
        retained
          .flatMap((section) => Array.from(section.querySelectorAll<HTMLElement>(".day-sheet")))
          .find((day) => day.getBoundingClientRect().bottom > 0) ?? retained[0];
      // A focused inline title saves on blur. Do that before eviction, while
      // its input and revision still belong to the mounted task.
      const focused = document.activeElement;
      if (
        focused instanceof HTMLElement &&
        root.current.contains(focused) &&
        !retained.some((section) => section.contains(focused))
      )
        focused.blur();
      position.current = {
        ...token,
        added,
        element,
        top: element?.getBoundingClientRect().top ?? 0,
      };
      // Keep measurement, the key change and the layout correction in one
      // frame. A competing j/k must always see the new boundary.
      pending.current = null;
      flushSync(() => {
        setStatus(undefined);
        if (token.jump) select(localDay(added));
        else if (!extended.includes(active)) select(localDay(extended[1]));
        change(extended);
      });
    } catch (error) {
      if (pending.current === token) {
        pending.current = null;
        setStatus({
          key,
          direction,
          error: error instanceof Error ? error.message : "Couldn’t load this week.",
        });
      }
    }
  }

  useLayoutEffect(() => {
    const container = root.current;
    const move = position.current;
    position.current = null;
    y.current = window.scrollY;
    if (!container || !move) return;
    const { added, direction, origin, element } = move;
    const inserted = container.querySelector<HTMLElement>(`[data-notebook-week="${added}"]`);
    if (!inserted) return;
    if (move.jump) {
      inserted.focus({ preventScroll: true });
      inserted.scrollIntoView({ block: "start" });
      return;
    }
    // Correct by the measured displacement of a retained section, including
    // the height of any week removed from the opposite end.
    if (element?.isConnected) {
      const pull = Math.min(move.pull, window.innerHeight * 0.6);
      window.scrollBy(0, element.getBoundingClientRect().top - move.top - pull);
      y.current = window.scrollY;
    }
    if (origin) return continueMotion(container, origin, direction, added);
    if (direction === 1 || !element) return;
    // Draft recovery, images and late task hints can resize a prepended
    // week after the commit. Compensate without undoing user scrolling.
    let last = inserted.getBoundingClientRect().height;
    const resize = new ResizeObserver(() => {
      const height = inserted.getBoundingClientRect().height;
      if (element.getBoundingClientRect().top >= window.innerHeight) return resize.disconnect();
      if (height !== last) {
        window.scrollBy(0, height - last);
        y.current = window.scrollY;
        last = height;
      }
    });
    resize.observe(inserted);
    return () => resize.disconnect();
  }, [key]);

  const inspectScroll = useEffectEvent(() => {
    const container = root.current;
    if (!container || paused) return;
    const delta = window.scrollY - y.current;
    y.current = window.scrollY;
    const entries = sections(container).map((section) => ({
      start: section.dataset.notebookWeek!,
      top: section.getBoundingClientRect().top,
    }));
    const selected = visibleWeek(entries, window.innerHeight);
    const focused = document.activeElement;
    const rect =
      focused?.closest(".day-sheet") && container.contains(focused)
        ? focused.getBoundingClientRect()
        : undefined;
    if (
      selected &&
      selected !== active &&
      !(rect && rect.top < window.innerHeight && rect.bottom > 0)
    )
      select(localDay(selected));
    if (
      delta > 0 &&
      container.getBoundingClientRect().bottom - window.innerHeight <
        Math.min(220, window.innerHeight * 0.3)
    )
      void extend(1);
  });
  const atEdge = useEffectEvent((delta: number, target: EventTarget | null) => {
    if (!root.current || paused || !delta || !(target instanceof Element)) return;
    const main = root.current.closest("main");
    if (target !== document.body && !main?.contains(target)) return;
    if (target.closest(".page-contents, [role=listbox], [role=menu], dialog, textarea, select"))
      return;
    if (delta < 0 && window.scrollY <= 1) void extend(-1, undefined, false, Math.abs(delta));
    else if (delta > 0 && root.current.getBoundingClientRect().bottom <= window.innerHeight + 2)
      void extend(1);
  });
  const boundary = useEffectEvent((event: Event) => {
    const direction = (event as CustomEvent).detail;
    if (
      paused ||
      filtered ||
      !(event.target instanceof HTMLElement) ||
      (direction !== -1 && direction !== 1)
    )
      return;
    event.preventDefault();
    void extend(direction, event.target);
  });

  useEffect(() => {
    const container = root.current;
    if (!container || paused) return;
    // A date jump may have scrolled the viewport while the stream was
    // paused. Only a new scroll should prefetch the next week.
    y.current = window.scrollY;
    let frame = 0;
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          inspectScroll();
        });
    };
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && Math.abs(event.deltaY) > Math.abs(event.deltaX))
        atEdge(event.deltaY, event.target);
    };
    let lastTouch = 0;
    const touchStart = (event: TouchEvent) => {
      lastTouch = event.touches[0].clientY;
    };
    const touchMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      const next = event.touches[0].clientY;
      atEdge(lastTouch - next, event.target);
      lastTouch = next;
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "PageUp" || event.key === "PageDown")
        atEdge((event.key === "PageUp" ? -1 : 1) * window.innerHeight, event.target);
    };
    const cross = (event: Event) => boundary(event);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("wheel", wheel, { passive: true });
    window.addEventListener("touchstart", touchStart, { passive: true });
    window.addEventListener("touchmove", touchMove, { passive: true });
    window.addEventListener("keydown", keyboard);
    container.addEventListener("notebook-boundary", cross);
    schedule();
    return () => {
      if (pending.current) setStatus(undefined);
      pending.current = null;
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("wheel", wheel);
      window.removeEventListener("touchstart", touchStart);
      window.removeEventListener("touchmove", touchMove);
      window.removeEventListener("keydown", keyboard);
      container.removeEventListener("notebook-boundary", cross);
    };
  }, [paused, key]);

  return (
    <div className="week-stream" ref={root} aria-busy={!!state && !state.error}>
      {previous && (
        <Edge
          direction={-1}
          date={previous}
          state={state?.direction === -1 ? state : undefined}
          load={() => void extend(-1, undefined, true)}
        />
      )}
      {weeks.map((start, i) => {
        const days = daysInWeek(start);
        const label = weekLabel(days);
        return (
          <section
            key={start}
            data-notebook-week={start}
            aria-label={"Week of " + label}
            tabIndex={-1}
          >
            {i > 0 && <h2 className="week-divider">{label}</h2>}
            {children(days)}
          </section>
        );
      })}
      {next && (
        <Edge
          direction={1}
          date={next}
          state={state?.direction === 1 ? state : undefined}
          load={() => void extend(1, undefined, true)}
        />
      )}
    </div>
  );
}
