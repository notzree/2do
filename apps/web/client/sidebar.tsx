import { useState, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Target, Repeat2, CalendarDays, ChartNoAxesColumn,
  Columns3,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronRight,
  GitBranch,
  Plus,
  Sparkles,
} from "lucide-react";
import { formatDate, type View } from "./calendar.ts";
import type { Preferences } from "./preferences.ts";
import { NotebookBrand } from "./notebook-brand.tsx";
import { agentsHref, chatLocation, openAgents, type AgentLocation } from "./agents-navigation.ts";
import { chatsQuery, newSideChat } from "./chats.ts";

const nav = [
  { view: "overview", title: "Overview", Icon: ChartNoAxesColumn },
  { view: "week", title: "Week", Icon: Columns3 },
  { view: "calendar", title: "Month", Icon: CalendarDays },
  { view: "habits", title: "Habits", Icon: Repeat2 },
  { view: "goals", title: "Goals", Icon: Target },
] as const;

type Props = {
  view: View;
  viewHref: (view: View) => string;
  date: Date;
  go: (view: View, date: Date, focused?: boolean) => void;
  settings: boolean;
  settingsHref: string;
  openSettings: () => void;
  prefs: Preferences;
  pendingReview: number;
  agents: AgentLocation | null;
};

type Navigate = (event: MouseEvent<HTMLAnchorElement>, action: () => void) => void;

function RecentChats({ route, navigate, close }: { route: AgentLocation; navigate: Navigate; close: () => void }) {
  const { data } = useQuery(chatsQuery);
  const recent = data?.filter(chat => !chat.archivedAt).slice(0, 7);
  return (
    <section className="contents recent-chats" aria-label="Recent conversations">
      <div className="recent-heading">
        <h2>Recent conversations</h2>
        <button type="button" aria-label="New side chat" title="New side chat" onClick={() => { newSideChat(); close(); }}>
          <Plus size={15} />
        </button>
      </div>
      {recent?.map(chat => (
        <a key={chat.id} href={agentsHref(chatLocation(chat.id))}
          aria-current={route.page === "chat" && route.id === chat.id ? "page" : undefined}
          onClick={event => navigate(event, () => openAgents(chatLocation(chat.id)))}>
          <GitBranch size={14} /><span>{chat.title}</span>
        </a>
      ))}
    </section>
  );
}
export function Sidebar({
  view,
  viewHref,
  date,
  go,
  settings,
  settingsHref,
  openSettings,
  prefs,
  pendingReview, agents,
}: Props) {
  const [open, setOpen] = useState(false);
  function navigate(event: MouseEvent<HTMLAnchorElement>, action: () => void) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    action();
    setOpen(false);
  }
  return (
    <>
      <div className="mobile-bar">
        <button aria-label="Toggle sidebar" aria-expanded={open} onClick={() => setOpen(!open)}>
          <PanelLeftOpen size={19} />
        </button>
        <NotebookBrand />
      </div>
      {open && (
        <button
          className="side-backdrop"
          aria-label="Close sidebar"
          onClick={() => setOpen(false)}
        />
      )}
      <aside
        className={"notebook-side" + (open ? " mobile-open" : "")}
        aria-label="Notebook sidebar"
      >
        <div className="brand-row">
          <a className="brand-link" href={viewHref("week")}
            onClick={(event) => navigate(event, () => go("week", date))}>
            <NotebookBrand />
          </a>
          <button
            className="mobile-close"
            aria-label="Close sidebar"
            onClick={() => setOpen(false)}
          >
            <PanelLeftClose size={17} />
          </button>
        </div>
        <nav aria-label="Planner views">
          {nav.map(({ view: v, title, Icon }) => (
            <a
              key={v}
              href={viewHref(v)}
              aria-current={!settings && !agents && view === v ? "page" : undefined}
              onClick={(e) => navigate(e, () => go(v, date))}
            >
              <Icon size={17} />
              {title}
              {prefs.keysEnabled && <kbd>g {prefs.bindings[v]}</kbd>}
            </a>
          ))}
          <a href={agentsHref({ page: "main" })} aria-current={agents ? "page" : undefined}
            onClick={event => navigate(event, () => openAgents())}>
            <Sparkles size={17} /> Agents
            {pendingReview > 0 && <small aria-label={pendingReview + " need action"}>{pendingReview}</small>}
            {prefs.keysEnabled && <kbd>g {prefs.bindings.agents}</kbd>}
          </a>
        </nav>
        {agents ? <RecentChats route={agents} navigate={navigate} close={() => setOpen(false)} /> : !settings && view === "calendar" && (
          <div className="contents">
            <h2>Selected day</h2>
            <button aria-current="date" onClick={() => { go("week", date, true); setOpen(false); }}>
              {formatDate(date, { weekday: "short", month: "short", day: "numeric" })}
              <ChevronRight size={12} />
            </button>
          </div>
        )}
        <div className="side-bottom">
          <a
            className="settings-link"
            href={settingsHref}
            aria-current={settings ? "page" : undefined}
            onClick={(e) => navigate(e, openSettings)}
          >
            <Settings size={16} />
            Settings{prefs.keysEnabled && <kbd>g {prefs.bindings.settings}</kbd>}
          </a>
        </div>
      </aside>
    </>
  );
}
