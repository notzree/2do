import { useEffect, useId, useRef, useState, type CSSProperties, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ChevronDown } from "lucide-react";

type Section = { element: HTMLElement; label: string };

export function PageContents({ content, focused }: { content: RefObject<HTMLDivElement | null>; focused: boolean }) {
  const [sections, setSections] = useState<Section[]>([]);
  const [active, setActive] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const destination = useRef<HTMLElement | null>(null);
  const listId = useId();
  const list = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const root = content.current;
    if (!root) return;
    // Day headings live in the editable document and may change before a draft is saved.
    const selector = focused ? "[data-contents-label], .ProseMirror > h3" : "[data-contents-label]";
    const collect = () => {
      const next = Array.from(root.querySelectorAll<HTMLElement>(selector), element => ({
        element, label: element.dataset.contentsLabel ?? element.textContent.trim(),
      })).filter(section => section.label);
      setSections(previous => previous.length === next.length && previous.every((section, i) =>
        section.element === next[i].element && section.label === next[i].label) ? previous : next);
    };
    collect();
    const observer = new MutationObserver(records => {
      if (records.some(record => record.type === "childList" || record.target.parentElement?.closest("h3"))) collect();
    });
    observer.observe(root, { childList: true, subtree: focused, characterData: focused });
    return () => observer.disconnect();
  }, [content, focused]);

  useEffect(() => {
    const root = content.current;
    if (!root || !sections.length) return;
    let frame = 0;
    let previouslyAtEnd = false;
    function measure() {
      frame = 0;
      const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      const readingLine = Math.min(96, window.innerHeight * .18);
      const positions = sections.map(section => section.element.getBoundingClientRect().top);
      let index = positions.findLastIndex(top => top <= readingLine);
      if (!atEnd && previouslyAtEnd) destination.current = null;
      previouslyAtEnd = atEnd;
      if (atEnd) {
        // Several short sections can share the same final scroll position.
        const chosen = sections.findIndex(section => section.element === destination.current);
        if (chosen >= 0 && positions[chosen] >= 0 && positions[chosen] < window.innerHeight) index = chosen;
        else if (window.scrollY > 0) index = sections.length - 1;
      }
      setActive(Math.max(0, index));
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure);
    }
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    sections.forEach(({ element }) => resize.observe(element));
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [content, sections]);

  useEffect(() => {
    const menu = list.current;
    const row = menu?.children[active];
    if (!menu || !row || !menu.clientHeight) return;
    const delta = row.getBoundingClientRect().top - menu.getBoundingClientRect().top;
    if (delta < 0) menu.scrollTop += delta;
    else if (delta + row.clientHeight > menu.clientHeight) menu.scrollTop += delta + row.clientHeight - menu.clientHeight;
  }, [active, expanded]);

  function jump(element: HTMLElement, index: number) {
    if (expanded) flushSync(() => setExpanded(false));
    destination.current = element;
    const focus = element.matches(".day-sheet") ? element.querySelector<HTMLElement>(".ProseMirror")
      : element.matches("details") ? element.querySelector("summary") : element.closest<HTMLElement>("[tabindex='-1']");
    (focus ?? element).focus({ preventScroll: true });
    const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
    if (atEnd && element.getBoundingClientRect().top >= 0) setActive(index);
    element.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }

  if (!sections.length) return null;
  return (
    <nav className="page-contents" aria-label="On this page">
      <p className="contents-caption">On this page</p>
      <button className="contents-disclosure" aria-expanded={expanded} aria-controls={listId}
        onClick={() => setExpanded(!expanded)}>On this page <ChevronDown size={14} aria-hidden="true" /></button>
      <ol id={listId} ref={list} data-expanded={expanded} style={{ "--section-index": Math.min(active, sections.length - 1) } as CSSProperties}>
        {sections.map(({ element, label }, index) => (
          <li key={element.id || index} data-nested={element.matches(".ProseMirror > h3") || undefined}>
            <button aria-current={active === index ? "location" : undefined} title={label}
              onClick={() => jump(element, index)}>{label}</button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
