import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ListBox, ListBoxItem } from "react-aria-components/ListBox";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { dayKey, formatDate, type WeekStart } from "./calendar.ts";
import { contentsDates, dateScroll } from "./contents-dates.ts";
import { localDay } from "./week-window.ts";
import "./contents-calendar.css";

type Props = {
  active: string;
  weekStart: WeekStart;
  jump: (key: string) => void;
  month: (day: Date) => void;
};
type Anchor = { key: string; offset: number };

function heightOfRow(menu: HTMLElement) {
  return (
    menu.querySelector<HTMLElement>("[data-contents-day]")?.getBoundingClientRect().height ?? 0
  );
}

export function ContentsCalendar({ active, weekStart, jump, month }: Props) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [pivot, setPivot] = useState(active);
  const [browsing, setBrowsing] = useState<{ origin: string; key: string }>();
  const dates = useMemo(() => contentsDates(pivot), [pivot]);
  const pending = useRef<Anchor | null>(null);
  const programmatic = useRef<number | null>(null);
  const today = dayKey(new Date());

  const position = useCallback(
    ({ key, offset }: Anchor) => {
      const menu = list.current;
      if (!menu) return;
      const index = dates.indexOf(key);
      if (index < 0) {
        pending.current = { key, offset };
        setPivot(key);
        return;
      }
      const height = heightOfRow(menu);
      if (!height || !menu.clientHeight) return;
      menu.scrollTop = Math.max(0, index + offset) * height;
      programmatic.current = menu.scrollTop;
    },
    [dates],
  );

  // A label rotation must not scroll the notebook or move the date under the pointer.
  useLayoutEffect(() => {
    if (pending.current) {
      const anchor = pending.current;
      pending.current = null;
      position(anchor);
    }
  }, [position]);

  // Follow a changed reading position, but leave independent browsing alone
  // until the notebook moves again. A closed mobile disclosure has no height.
  const follow = useRef(position);
  useLayoutEffect(() => {
    follow.current = position;
  }, [position]);
  useLayoutEffect(() => {
    const menu = list.current;
    if (!menu) return;
    const align = () => {
      if (!menu.clientHeight) return;
      const current = menu.querySelector<HTMLElement>(`[data-contents-day="${active}"]`);
      const height = heightOfRow(menu);
      const y = current ? current.offsetTop - menu.scrollTop : -Infinity;
      if (!current || y < height || y + 2 * height > menu.clientHeight || menu.scrollTop === 0)
        follow.current({
          key: active,
          offset: -Math.min(3, Math.floor(menu.clientHeight / (height || 1) / 3)),
        });
    };
    align();
    const resize = new ResizeObserver(align);
    resize.observe(menu);
    return () => resize.disconnect();
  }, [active, expanded]);

  function scroll() {
    const menu = list.current;
    if (!menu) return;
    const target = programmatic.current;
    programmatic.current = null;
    if (target !== null && Math.abs(menu.scrollTop - target) < 1) return;
    const read = dateScroll(dates, menu.scrollTop, menu.clientHeight, heightOfRow(menu));
    if (!read) return;
    setBrowsing((current) =>
      current?.origin === active && current.key.slice(0, 7) === read.reading.slice(0, 7)
        ? current
        : { origin: active, key: read.reading },
    );
    if (read.rotate && read.rotate.pivot !== pivot) {
      pending.current = { key: read.rotate.pivot, offset: read.rotate.fraction };
      setPivot(read.rotate.pivot);
    }
  }

  const rows = useMemo(
    () =>
      dates.map((key) => {
        const day = localDay(key);
        const label = formatDate(day, { dateStyle: "full" });
        return (
          <ListBoxItem
            key={key}
            id={key}
            className="contents-date"
            textValue={label}
            aria-label={label}
            data-contents-day={key}
            data-week-start={day.getDay() === weekStart || undefined}
            data-today={key === today || undefined}
          >
            <span>{formatDate(day, { weekday: "short" })}</span>
            <time dateTime={key}>{formatDate(day, { month: "short", day: "numeric" })}</time>
          </ListBoxItem>
        );
      }),
    [dates, today, weekStart],
  );
  const monthDay = localDay(browsing?.origin === active ? browsing.key : active);
  const monthLabel = formatDate(monthDay, { month: "long", year: "numeric" });
  return (
    <nav
      className="page-contents contents-calendar"
      aria-label="On this page"
      onKeyDown={(event) => {
        if (event.key === "Escape" && expanded) {
          event.preventDefault();
          setExpanded(false);
          event.currentTarget.querySelector<HTMLButtonElement>(".contents-disclosure")?.focus();
        }
      }}
    >
      <div className="contents-calendar-head">
        <p className="contents-caption">On this page</p>
        <button
          type="button"
          className="contents-disclosure"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          On this page <ChevronDown size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="contents-month"
          aria-label={"Open " + monthLabel + " in Month"}
          onClick={() => month(monthDay)}
        >
          {monthLabel} <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </div>
      <ListBox
        id={id}
        ref={list}
        aria-label="Jump to date"
        className="contents-dates"
        data-expanded={expanded}
        selectionMode="single"
        selectedKeys={[active]}
        onScroll={scroll}
        onSelectionChange={(keys) => {
          if (keys === "all") return;
          const chosen = String([...keys][0] ?? active);
          setExpanded(false);
          setBrowsing(undefined);
          jump(chosen);
        }}
      >
        {rows}
      </ListBox>
    </nav>
  );
}
