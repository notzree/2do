import { ContentsCalendar } from "./contents-calendar.tsx";
import { localDay } from "./week-window.ts";
import type { WeekStart } from "./calendar.ts";
import { useEffect, useId, useRef, useState, type CSSProperties, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ChevronDown } from "lucide-react";

type Section = { element: HTMLElement; label: string; key: string };

type Props = {
  content: RefObject<HTMLDivElement | null>;
  focused: boolean;
  day: string;
  weekStart: WeekStart;
  openDay: (day: Date) => void;
  openMonth: (day: Date) => void;
};

export function PageContents({ content, focused, day, weekStart, openDay, openMonth }: Props) {
  const [sections, setSections] = useState<Section[]>([]);
  const [active, setActive] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const requested = useRef<string | null>(null);
  const destination = useRef<HTMLElement | null>(null);
  const listId = useId();
  const list = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const root = content.current;
    if (!root) return;
    // Day headings live in the editable document and may change before a draft is saved.
    const selector = focused
      ? "[data-contents-label], .ProseMirror > h3"
      : "[data-notebook-week] [data-contents-label]";
    const keys = new WeakMap<HTMLElement, string>();
    const collect = () => {
      const next = Array.from(root.querySelectorAll<HTMLElement>(selector), (element) => {
        const key = keys.get(element) ?? (element.id || crypto.randomUUID());
        keys.set(element, key);
        return { key, element, label: element.dataset.contentsLabel ?? element.textContent.trim() };
      }).filter((section) => section.label);
      setSections((previous) =>
        previous.length === next.length &&
        previous.every(
          (section, i) => section.element === next[i].element && section.label === next[i].label,
        )
          ? previous
          : next,
      );
    };
    collect();
    const observer = new MutationObserver((records) => {
      if (
        records.some((record) =>
          focused
            ? record.type === "childList" || record.target.parentElement?.closest("h3")
            : record.target instanceof Element && !record.target.closest(".day-sheet"),
        )
      )
        collect();
    });
    observer.observe(root, { childList: true, subtree: true, characterData: focused });
    return () => observer.disconnect();
  }, [content, focused]);

  useEffect(() => {
    const root = content.current;
    if (!root || !sections.length) return;
    if (!focused && requested.current) {
      const target = sections.find((s) => s.element.dataset.day === requested.current);
      if (target) {
        destination.current = target.element;
        requested.current = null;
        target.element.scrollIntoView({ block: "start", behavior: "instant" });
      }
    }
    let frame = 0;
    // A jump can be followed by several layout changes as individual
    // editors restore their documents. Keep the intended date until the
    // person starts scrolling again, even when another short day is above it.
    function resumeTracking(event: Event) {
      if (event.target instanceof Element && event.target.closest(".page-contents")) return;
      if (
        event instanceof KeyboardEvent &&
        !["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", "j", "k", " "].includes(
          event.key,
        )
      )
        return;
      destination.current = null;
      requested.current = null;
    }
    function focusDay(event: FocusEvent) {
      if (focused || !(event.target instanceof Element)) return;
      const sheet = event.target.closest<HTMLElement>(".day-sheet");
      if (sheet) {
        destination.current = sheet;
        schedule();
      }
    }
    function measure() {
      frame = 0;
      const atEnd =
        window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      const readingLine = Math.min(96, window.innerHeight * 0.18);
      const positions = sections.map((section) => section.element.getBoundingClientRect().top);
      let index = positions.findLastIndex((top) => top <= readingLine);
      const chosen = sections.findIndex((section) => section.element === destination.current);
      if (chosen >= 0 && positions[chosen] >= -2 && positions[chosen] < window.innerHeight)
        index = chosen;
      else if (atEnd && window.scrollY > 0) index = sections.length - 1;
      setActive(Math.max(0, index));
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure);
    }
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    sections.forEach(({ element }) => resize.observe(element));
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const type of inputs) window.addEventListener(type, resumeTracking, { passive: true });
    root.addEventListener("focusin", focusDay);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      for (const type of inputs) window.removeEventListener(type, resumeTracking);
      root.removeEventListener("focusin", focusDay);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [content, sections, focused]);

  useEffect(() => {
    const menu = list.current;
    const row = menu?.children[active];
    if (!menu || !row || !menu.clientHeight) return;
    const delta = row.getBoundingClientRect().top - menu.getBoundingClientRect().top;
    if (delta < 0) menu.scrollTop += delta;
    else if (delta + row.clientHeight > menu.clientHeight)
      menu.scrollTop += delta + row.clientHeight - menu.clientHeight;
  }, [active, expanded]);

  function jump(element: HTMLElement, index: number) {
    if (expanded) flushSync(() => setExpanded(false));
    destination.current = element;
    const focus = element.matches(".day-sheet")
      ? element.querySelector<HTMLElement>(".ProseMirror")
      : element.matches("details")
        ? element.querySelector("summary")
        : element.closest<HTMLElement>("[tabindex='-1']");
    (focus ?? element).focus({ preventScroll: true });
    const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
    if (atEnd && element.getBoundingClientRect().top >= 0) setActive(index);
    element.scrollIntoView({
      block: "start",
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }

  if (!focused) {
    const visible = sections[active]?.element;
    const reading = visible?.isConnected ? (visible.dataset.day ?? day) : day;
    return (
      <ContentsCalendar
        active={reading}
        weekStart={weekStart}
        month={openMonth}
        jump={(key) => {
          const index = sections.findIndex((section) => section.element.dataset.day === key);
          requested.current = null;
          if (index === -1) {
            requested.current = key;
            destination.current = null;
            openDay(localDay(key));
            return;
          }
          jump(sections[index].element, index);
        }}
      />
    );
  }
  if (!sections.length) return null;
  return (
    <nav className="page-contents" aria-label="On this page">
      <p className="contents-caption">On this page</p>
      <button
        className="contents-disclosure"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded(!expanded)}
      >
        On this page <ChevronDown size={14} aria-hidden="true" />
      </button>
      <ol
        id={listId}
        ref={list}
        data-expanded={expanded}
        style={{ "--section-index": Math.min(active, sections.length - 1) } as CSSProperties}
      >
        {sections.map(({ element, label, key }, index) => (
          <li key={key} data-nested={element.matches(".ProseMirror > h3") || undefined}>
            <button
              aria-current={active === index ? "location" : undefined}
              title={label}
              onClick={() => jump(element, index)}
            >
              {label}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
