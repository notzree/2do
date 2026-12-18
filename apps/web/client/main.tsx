import "./style.css";
import {Backlog} from "./planning-workspace.tsx";
const OverviewPage = lazy(() => import("./overview-page.tsx").then(m => ({ default: m.OverviewPage })));
const Habits = lazy(() => import("./habits.tsx").then(m => ({ default: m.Habits })));
import {NotebookReminderStatus} from "./item-reminder.tsx";
import {FindTime} from "./find-time.tsx";
import { currentAgents, notebookReturnHref, openAgents, returnToNotebook } from "./agents-navigation.ts";
import { AgentsWorkspaceView } from "./agents-workspace.tsx";
import { LazyChatbar } from "./lazy-chatbar.tsx";
import { toggleTaskCancellation, NotebookNavigation } from "./commands.ts";
import { selectChat, newSideChat, captureChatTask, useChats, chatClient } from "./chats.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import type { WorkspaceCommandEvent } from "./agent-workspace.ts";
import { recoverDeviceSubmissions } from "./device-delivery.ts";
import { planKey, queryClient, useVerifiedScope } from "./query.ts";
import { ErrorBoundary } from "./error-boundary.tsx";
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import type { Plan, Task } from "@2do/api/plan";
import { useTaskView } from "./task-navigation.ts";
import {
  dayKey,
  formatDate,
  offsetDay,
  weekOfMonth,
  nextDate,
  previousDate,
  views,
  type View,
} from "./calendar.ts";
import { RecoveryRange } from "./recovery.tsx";
import { MonthCalendar } from "./month-calendar.tsx";
import { NotebookComments } from "./notebook-comments.tsx";
import { Sidebar } from "./sidebar.tsx";
import { PageContents } from "./page-contents.tsx";
import { WeekLoading, WeekStream } from "./week-stream.tsx";
import { useNotebookData, useWorkspacePlan } from "./notebook-data.ts";
import { SubtypeFilterMenu, TaskFilterFeedback } from "./subtype-filter-menu.tsx";
import { noSubtypeFilter, readSubtypeFilter, withSubtypeFilter, type SubtypeFilter } from "./planner-task-filter.ts";
import { FilteredNotebookDays } from "./filtered-notebook-days.tsx";
import "./notebook-page.css";
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Search,
  ScanSearch,
  Keyboard,
  Sparkles,
} from "lucide-react";
import { type ListActions } from "./agenda.tsx";
import { WorkspaceCommands, type CommandScope } from "./workspace-commands.tsx";
import { useInboxCounts } from "./agent-inbox-api.ts";
import { FocusedTask } from "./task-page.tsx";
import { usePlannerTaskHints } from "./task-summary-api.ts";
import { WeekTaskHints } from "./task-hints.tsx";
import { usePlannerKeys } from "./vim.ts";
import { planQuery } from "./use-plan.ts";
import { Settings } from "./settings.tsx";
import { sections, type Section } from "./settings-sections.ts";
import { useReportSettings } from "./plugin-report-api.ts";
import type { Command, Preferences } from "./preferences.ts";
import { setActivePanel, useWorkspacePanels } from "./workspace-panels.ts";

const GoalsPage = lazy(() => import("./goal-settings.tsx").then(m => ({ default: m.GoalsPage })));
const DayEditor = lazy(() => import("./day-editor.tsx").then(m => ({ default: m.DayEditor })));

function readLocation() {
  const url = new URL(currentAgents() ? notebookReturnHref() ?? "/app/week" : location.href, location.origin);
  const segment = url.pathname.split("/")[2];
  const params = url.searchParams;
  const legacyGoals = segment === "settings" && params.get("section") === "goals";
  const settings = segment === "settings" && !legacyGoals;
  const view = legacyGoals ? "goals" : segment==="week" && params.get("backlog")==="1" ? "backlog" : views.find((v) => v === (settings ? params.get("from") : segment)) ?? "week";
  const section = settings
    ? (sections.find((s) => s.id === params.get("section"))?.id ?? "appearance")
    : null;
  const key = params.get("date") ?? "";
  const date = new Date(key + "T00:00:00");
  const selected = dayKey(date) === key ? date : new Date();
  const focused = view === "week" && (segment === "day" || params.get("focus") === "1");
  return { view, date: selected, section, focused, filter: readSubtypeFilter(params) };
}

type Go = (view: View, date: Date, focused?: boolean) => void;

function LocalClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: number;
    const update = () => {
      const next = new Date();
      setNow(next);
      timer = window.setTimeout(update, 60_000 - next.getTime() % 60_000);
    };
    update();
    return () => window.clearTimeout(timer);
  }, []);
  return <time className="status-clock" dateTime={now.toISOString()} title="Current local time">
    {now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
  </time>;
}

const weekRange = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" });

function plannerHref(view: View, date: Date, focused: boolean, filter: SubtypeFilter) {
  return withSubtypeFilter("/app/" + (view==="backlog" ? "week" : focused && view === "week" ? "day" : view) + "?date=" + dayKey(date) + (view==="backlog"?"&backlog=1":""), filter);
}

function NotebookControls({ view, focused, today, shift, commands, inspect, filterControl }: {
  view: View;
  focused: boolean;
  today: () => void;
  shift: (amount: number) => void;
  commands: () => void;
  inspect: () => void;
  filterControl: ReactNode;
}) {
  const unit = view === "calendar" ? "month" : focused ? "day" : "week";
  return (
    <div className="controls notebook-controls">
      {filterControl}
      <button type="button" className="commands-trigger" aria-label="Commands" title="Commands" onClick={commands}>
        <Search size={14} /><span>Commands</span><kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd>
      </button>
      <span className="tool-divider" />
      <button aria-label={`Previous ${unit}`} onClick={() => shift(-1)}><ChevronLeft size={15} /></button>
      <button onClick={today}>Today</button>
      <button aria-label={`Next ${unit}`} onClick={() => shift(1)}><ChevronRight size={15} /></button>
      <button type="button" onClick={inspect} aria-label="Choose a task to inspect"
        title="Open a task"><ScanSearch size={15}/></button>
    </div>
  );
}

function WeekHeading({ days, focused, tasks, selectedDate, weekStart, navigate, controls, filter }: {
  days: Date[]; focused: boolean; tasks?: Task[]; selectedDate: Date; weekStart: Preferences["weekStart"];
  navigate: (view: View) => void; controls: ReactNode;
  filter: SubtypeFilter;
}) {
  const start = days[0], end = days[days.length - 1];
  const scheduled = tasks;
  const work=scheduled?.filter(t=>t.kind==="task")??[];
  const events=scheduled?.filter(t=>t.kind==="event").length??0;
  const open = work.filter(t => t.status === "planned").length;
  const done = work.filter(t => t.completed).length;
  const cancelled = work.length - open - done;
  const range = focused ? formatDate(start, { weekday: "long", month: "short", day: "numeric" })
    : start.getMonth() === end.getMonth() ? weekRange.formatRange(start, end)
    : [start, end].map(d => formatDate(d, { month: "short", day: "numeric" })).join(" – ");
  const week = "Week " + weekOfMonth(selectedDate, weekStart);
  function parentLink(view: View, label: string) {
    return <a href={plannerHref(view, selectedDate, false, filter)} onClick={event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(view);
    }}>{label}</a>;
  }
  return (
    <div className="week-heading">
      <nav aria-label="Breadcrumb" className="notebook-breadcrumb">
        <ol>
          <li>{parentLink("calendar", formatDate(selectedDate, { month: "long", year: "numeric" }))}</li>
          <li><ChevronRight aria-hidden="true" />{focused ? parentLink("week", week) : <span aria-current="page">{week}</span>}</li>
          {focused && <li><ChevronRight aria-hidden="true" /><span aria-current="page">{formatDate(start, { weekday: "long" })}</span></li>}
        </ol>
      </nav>
      <div className="notebook-title-row"><h1>{range}</h1>{controls}</div>
      {scheduled && <p className="week-meta">{open} planned {open === 1 ? "task" : "tasks"} <i>·</i> {done} completed{cancelled > 0 && <> <i>·</i> {cancelled} cancelled</>}{events>0 && <> <i>·</i> {events} {events===1?"event":"events"}</>}</p>}
    </div>
  );
}

type NotebookProps = {
  backlogOpen:boolean;
  backlogCount?: number;
  weeks: string[];
  setWeeks: (weeks: string[]) => void;
  paused: boolean;
  timeZone: string;
  view: View;
  date: Date;
  days: Date[];
  focused: boolean;
  prefs: Preferences;
  actions?: ListActions;
  error: string;
  go: Go;
  navigateParent: (view: View) => void;
  shift: (amount: number) => void;
  focusTarget: string | null;
  finishFocus: () => void;
  selectDay: (day: Date) => void;
  commands: () => void;
  inspect: () => void;
  renderFooter: (hintStatus?: string) => ReactNode;
  openSettings: (section: Section, anchor?: string) => void;
  filter: SubtypeFilter;
  changeFilter: (filter: SubtypeFilter) => void;
};

function WeekEntries({ days, focused, prefs, selectDay, go, shift, focusTarget, finishFocus, filter, changeFilter,
  actions, hints, weeks, setWeeks, paused, timeZone, pages }: NotebookProps & {
    actions: ListActions; hints: ReturnType<typeof usePlannerTaskHints>; pages: Date[];
  }) {
  const filtering = filter.ids.length > 0;
  function entries(period: Date[]) {
    if (filtering) {
      const groups = hints.groups.filter(group => period.some(d => dayKey(d) === dayKey(group.day)));
      if (!groups.length && hints.groups.length) return <p className="filter-feedback">No matches this week.</p>;
      return <FilteredNotebookDays groups={groups} actions={actions} focused={focused}
        select={selectDay} focus={day => go("week", day, true)} />;
    }
    return <Suspense fallback={<WeekLoading days={period} />}>
        {period.map(day => (
          <DayEditor
            key={dayKey(day)}
            day={day}
            focused={focused}
            shiftPeriod={shift}
            toggleFocus={() => go("week", day, !focused)}
            onSelect={() => selectDay(day)}
            onFocusRequested={focusTarget === dayKey(day) ? finishFocus : undefined}
            vim={prefs.keysEnabled}
            bindings={prefs.bindings}
            {...actions}
          />
        ))}
      </Suspense>;
  }
  return (
    <RecoveryRange from={dayKey(pages[0])} to={dayKey(offsetDay(pages[pages.length-1],1))}><WeekTaskHints hints={hints} showErrors={!filtering}>
      {filtering && <TaskFilterFeedback results={hints} empty={!hints.groups.length} message="No tasks match this filter." clear={() => changeFilter(noSubtypeFilter)} />}
      {focused ? entries(days) : <WeekStream weeks={weeks} active={dayKey(days[0])} timeZone={timeZone}
        paused={paused} filtered={filtering} change={setWeeks} select={selectDay}>{entries}</WeekStream>}
    </WeekTaskHints></RecoveryRange>
  );
}

function NotebookStatus({ error, actions, view, days }: Pick<NotebookProps, "error" | "actions" | "view" | "days">) {
  if (error) return <p className="error" role="alert">
    {error}{" "}
    {!actions && <button type="button" onClick={() => void queryClient.invalidateQueries({ queryKey: planKey })}>Retry</button>}
  </p>;
  if (actions) return null;
  return view === "week" ? <WeekLoading days={days} /> : <p role="status">Opening calendar…</p>;
}

function Notebook(props: NotebookProps) {
  const { view, date, days, focused, prefs, actions, error, go, navigateParent, shift,
    commands, inspect, renderFooter, openSettings, filter, changeFilter } = props;
  const {backlogOpen}=props;
  const filtering = filter.ids.length > 0;
  const { hints, pages, targets, headingTasks, visible } = useNotebookData({
    view, date, focused, weekStart: prefs.weekStart, backlogOpen, weeks: props.weeks, days, filter, plan: actions?.plan,
  });
  const clearFilter = () => changeFilter(noSubtypeFilter);
  const entries = useRef<HTMLDivElement>(null);
  const controls = <NotebookControls view={view} focused={focused} shift={shift} commands={commands}
    filterControl={<SubtypeFilterMenu filter={filter} change={changeFilter} />}
    inspect={inspect} today={() => go(view, new Date(), focused)} />;
  const status = <NotebookStatus error={error} actions={actions} view={view} days={days} />;
  return <NotebookComments targets={targets}>{view === "calendar" ? <>
    <main className="notebook-main" tabIndex={-1}>
      <header className="notebook-top">
        <span className="notebook-crumb"><BookOpen size={14} /> Notebook <ChevronRight size={12} /> Month</span>
        {controls}
      </header>
      <div className="month-page">
        {status}
        {actions && <MonthCalendar date={date} weekStart={prefs.weekStart} tasks={visible}
          onFocusRequested={props.focusTarget === dayKey(date) ? props.finishFocus : undefined}
          filter={filtering ? { results: hints, clear: clearFilter } : undefined}
          update={actions.mutate.updateTask} busy={actions.busy} open={actions.open} select={d => go(view, d)}
          openWeek={() => go("week", date)} openSettings={openSettings} />}
      </div>
    </main>
    {renderFooter(hints.status)}
  </> : <>
    <main className="notebook-main" tabIndex={-1}>
      <div className="paper notebook-page">
        <WeekHeading days={days} selectedDate={date} weekStart={prefs.weekStart} focused={focused}
          tasks={headingTasks} navigate={navigateParent} controls={controls} filter={filter} />
        <PageContents key={focused ? "day-" + dayKey(days[0]) : "week"} content={entries} focused={focused}
          day={dayKey(date)} weekStart={prefs.weekStart}
          openDay={day => go("week",day)} openMonth={day => go("calendar",day)} />
        <div ref={entries} className="notebook-entries">
          {!focused && (
            <div className="week-backlog">
              <button type="button" aria-expanded={backlogOpen} aria-controls="week-backlog-content"
                onClick={() => go(backlogOpen ? "week" : "backlog", date)}>
                <ChevronRight size={14} /> Backlog · {props.backlogCount ?? visible.filter(t => t.kind === "task" &&
                  t.status === "planned" && !t.schedule && !t.currentDay && !t.workSessions?.length).length}
              </button>
              {backlogOpen && actions && (
                <Backlog plan={{ ...actions.plan, tasks: visible }} date={dayKey(date)} inspect={actions.open}
                  update={actions.mutate.updateTask} busy={actions.busy} />
              )}
            </div>
          )}
          {focused && actions && <FindTime date={dayKey(date)} workspace={{plan:actions.plan,mutate:actions.mutate,inspect:actions.open}}/>}
          {status}
          {actions && <WeekEntries {...props} actions={actions} hints={hints} pages={pages} />}
        </div>
      </div>
    </main>
    {renderFooter(hints.status)}
  </>}</NotebookComments>;
}

function focusedEditorMode() {
  const active = document.activeElement;
  if (active?.matches("[data-inline-title]")) return "Insert";
  return active?.closest<HTMLElement>(".writing-surface")?.dataset.mode ?? "Normal";
}

function PlannerStatus({ prefs, dateKey, section, view, hintStatus, openNotebookChat, openSettings }: {
  prefs: Preferences;
  dateKey: string;
  section: Section | null;
  view: View;
  hintStatus?: string;
  openNotebookChat: () => void;
  openSettings: (section: Section, anchor?: string) => void;
}) {
  const [editorMode, setEditorMode] = useState(focusedEditorMode);
  useEffect(() => {
    const modeChanged = (event: Event) => setEditorMode((event as CustomEvent<string>).detail);
    const focusChanged = () => setEditorMode(focusedEditorMode());
    window.addEventListener("notebook-mode", modeChanged);
    window.addEventListener("focusin", focusChanged);
    return () => {
      window.removeEventListener("notebook-mode", modeChanged);
      window.removeEventListener("focusin", focusChanged);
    };
  }, []);
  const inNotebook = !section && view === "week";
  let keys: string | undefined;
  if (inNotebook) {
    keys = !prefs.keysEnabled ? "/ commands" : editorMode === "Insert"
      ? "/ commands · Esc normal" : "j/k move · o capture · e details · r remind";
  } else if (!section && view === "calendar" && prefs.keysEnabled) keys = "h j k l move";
  return (
    <footer className="planner-status" aria-label="Workspace status">
      {inNotebook && prefs.keysEnabled && <strong className="mode-indicator" data-mode={editorMode}>{editorMode}</strong>}
      <time dateTime={dateKey}>{dateKey}</time>
      <LocalClock />
      {keys && <span className="status-keys">{keys}</span>}
      <span className="status-state" role="status">{hintStatus}</span>
      <button type="button" data-chat-launch onClick={openNotebookChat}><Sparkles size={12}/> Quick chat
        {prefs.keysEnabled && <kbd>g {prefs.bindings.copilot}</kbd>}
      </button>
      <button type="button" onClick={() => openSettings("goals")}>Goals</button>
      <button type="button" onClick={() => openSettings("keybinds")}><Keyboard size={13}/> Keymap</button>
    </footer>
  );
}

function openRequestedTask(taskId: string | undefined, cached: Plan | undefined, open: (id: string) => void) {
  if (!taskId) return false;
  const requestedAt = location.href;
  const inspect = (plan: Plan) => {
    if (location.href !== requestedAt || !plan.tasks.some(task => task.id === taskId)) return false;
    open(taskId);
    return true;
  };
  return cached && inspect(cached) ? true : queryClient.fetchQuery(planQuery).then(inspect);
}

function useCommandPalette(){
  const [palette,setPalette]=useState<CommandScope|null>(null);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
          !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      if (document.querySelector("dialog[open]:not(.workspace-commands)")) return;
      event.preventDefault();
      setPalette((current) => current ? null : "commands");
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  return [palette,setPalette] as const;
}
function usePushDestination(){
  useEffect(() => {
    const target = new URLSearchParams(window.location.search).get("inbox");
    if (new URLSearchParams(location.search).has("task")) return;
    if (target) openAgents({page:"item",id:target},true);
  }, []);
}

function executeNavigation(command:Command,nav:{view:View;date:Date;focused:boolean;go:(view:View,date:Date,focused?:boolean,requestFocus?:boolean)=>void;chat:()=>void;settings:()=>void}){
  if(command==="agents")return openAgents();
  if(command==="settings")return nav.settings();
  if(command==="copilot")return nav.chat();
  if(command==="today")return nav.go(nav.view,new Date(),nav.focused);
  if(command==="nextDay" || command==="nextWeek" || command==="nextMonth")return nav.go(nav.view,nextDate(nav.date,command),nav.focused,true);
  if(command==="previousDay" || command==="previousWeek" || command==="previousMonth")return nav.go(nav.view,previousDate(nav.date,command),nav.focused,true);
  nav.go(command,nav.date,false,true);
}

function PlannerView({
  prefs,
  change,
}: {
  prefs: Preferences;
  change: (patch: Partial<Preferences>) => void;
}) {
  const [{ view:destination, date, section, focused, filter }, setLocation] = useState(readLocation);
  const backlogOpen=destination==="backlog";
  const view=backlogOpen?"week":destination;
  const agents=currentAgents();
  useReportSettings();
  const settingsOpen = !agents && section !== null;
  const inboxCounts = useInboxCounts();
  usePushDestination();
  const panel = useWorkspacePanels((s) => s.activePanel);
  const taskView = useTaskView();
  const [palette,setPalette]=useCommandPalette();
  const captureTarget = useRef<string | null>(null);
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const dateKey = dayKey(date);
  const { data, fullPlan, windowPlan, workspacePlan, error, busy, mutate, days, weeks, setWeeks, timeZone, navigate } =
    useWorkspacePlan({ view, date, focused, weekStart: prefs.weekStart, backlogOpen },
      !agents && !section && (!taskView.current || !!taskView.current.preserveWorkspace), !!palette || !!taskView.current);

  useEffect(() => {
    const pop = () => {
      setFocusTarget(null);
      setLocation(readLocation());
      if (currentAgents()) setActivePanel(null);
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  function go(nextView: View, nextDate: Date, nextFocused = false, requestFocus = nextView === "week", nextFilter = filter, anchor = "") {
    taskView.leave();
    navigate(nextView, nextDate, nextFocused);
    const link = plannerHref(nextView, nextDate, nextFocused, nextFilter) + (anchor ? "#" + anchor : "");
    if (location.pathname + location.search + location.hash !== link) history.pushState(null, "", link);
    setFocusTarget(requestFocus && (nextView === "calendar" || (nextView === "week" && !nextFilter.ids.length)) ? dayKey(nextDate) : null);
    setLocation({ view: nextView, date: nextDate, section: null, focused: nextFocused, filter: nextFilter });
  }
  function changeFilter(next: SubtypeFilter) {
    history.replaceState(history.state, "", withSubtypeFilter(location.href, next));
    setFocusTarget(null);
    setWeeks([]);
    setLocation(current => ({ ...current, filter: next }));
  }
  function selectDay(day: Date) {
    if (taskView.current || view !== "week" || dayKey(day) === dateKey) return;
    setFocusTarget(null);
    history.replaceState(null, "", plannerHref(view, day, focused, filter));
    setLocation({ view, date: day, section: null, focused, filter });
  }
  function settingsHref(nextSection: Section) {
    const params = new URLSearchParams({ from: view, date: dateKey });
    if (focused) params.set("focus", "1");
    if (nextSection !== "appearance") params.set("section", nextSection);
    return withSubtypeFilter("/app/settings?" + params, filter);
  }
  function openSettings(nextSection: Section = "appearance", anchor?: string) {
    if (nextSection === "goals") return go("goals", date, false, false, filter, anchor);
    taskView.leave();
    const link = settingsHref(nextSection) + (anchor ? "#" + anchor : "");
    if (location.pathname + location.search + location.hash !== link) history.pushState(null, "", link);
    setFocusTarget(null);
    setLocation({ view, date, section: nextSection, focused, filter });
  }
  function runCommand(command:Command){
    executeNavigation(command,{view,date,focused,go,chat:openNotebookChat,settings:openSettings});
  }
  function openNotebookChat() {
    const task = document.activeElement?.closest<HTMLElement>("[data-task], .embedded.taskRef");
    captureChatTask(taskView.current?.id ?? task?.dataset.task ?? task?.dataset.id);
    if (agents) returnToNotebook(() => go(view, date, focused));
    selectChat(useChats.getState().selected);
  }
  useEffect(() => {
    window.scrollTo(0, 0);
    document.querySelector<HTMLElement>("main")?.focus({ preventScroll: true });
  }, [settingsOpen]);
  function shift(by: number) {
    go(
      view,
      view === "calendar"
        ? new Date(date.getFullYear(), date.getMonth() + by, 1)
        : offsetDay(date, by * (focused ? 1 : 7)),
      focused,
    );
  }
  function openTask(id: string, showGraph = false) {
    setActivePanel(null);
    taskView.open(id, showGraph);
  }
  function startCapture() {
    captureTarget.current = dateKey;
    go("week", date, view === "week" && focused, true, noSubtypeFilter);
  }
  const plannerScope = useVerifiedScope();
  useEffect(() => {
    if (!plannerScope) return;
    const recover = () => { void recoverDeviceSubmissions(plannerScope,chatClient).catch(()=>{}); };
    recover();
    const interval = window.setInterval(recover,30_000);
    window.addEventListener("online",recover);
    return () => {window.clearInterval(interval);window.removeEventListener("online",recover);};
  },[plannerScope]);
  const onDeviceCommand = useEffectEvent(({detail:{action, reply}}:WorkspaceCommandEvent) => {
    switch (action.command) {
      case "graph":
      case "inspectTask":
        reply(openRequestedTask(action.taskId, data, (taskId) => {
          if (section || agents) go(view, date, focused);
          openTask(taskId, action.command === "graph");
        }));
        return;
      case "openConnection": openSettings("connections"); break;
      case "appearance": openSettings("appearance"); break;
      case "settings": openSettings(action.section); break;
      case "inbox": openAgents(action.itemId?{page:"item",id:action.itemId,action:action.inboxAction}:{page:"attention"}); break;
      case "gmailSuggestions":
        openSettings("agent", "gmail-suggestions");
        requestAnimationFrame(() => {
          const control = document.getElementById("gmail-suggestions");
          control?.scrollIntoView({block:"center"});
          control?.focus({preventScroll:true});
        }); break;
      case "newChat": newSideChat(); break;
      case "switchChat":
        if (!action.chatId || (action.chatId !== "me" && !queryClient.getQueryData<ReadonlyArray<{id:string}>>(["chats"])?.some(c => c.id === action.chatId))) {reply(false);return;}
        selectChat(action.chatId); break;
      case "commands": setPalette("commands"); break;
      case "capture": startCapture(); break;
      case "backlog": case "overview": case "habits": case "goals": case "week":
      case "calendar": go(action.command, action.date ? new Date(action.date + "T00:00:00") : date); break;
      case "editSelection": case "undoDraft": case "redoDraft": reply(false); return;
      default: runCommand(action.command);
    }
    reply(true);
  });
  useEffect(() => {
    const onCommand = (event:Event) => onDeviceCommand(event as WorkspaceCommandEvent);
    window.addEventListener("agent-workspace-command",onCommand);
    return () => window.removeEventListener("agent-workspace-command",onCommand);
  },[]);
  usePlannerKeys({
    capture: !section && view === "week" && filter.ids.length ? startCapture : undefined,
    selectedDay: dateKey,
    deleteTask: (id) => { void mutate.deleteTask(id); },
    toggleCancellation: (id) => {
      const task = data?.tasks.find(item => item.id === id);
      if (task && !busy) toggleTaskCancellation(task, mutate.updateTask);
    },
    inspect: openTask,
    enabled: prefs.keysEnabled && !agents,
    bindings: prefs.bindings,
    command: runCommand,
    shift: (by) => {
      if (!section) shift(by);
    },
    help: () => openSettings("keybinds"),
    calendarDay: (key, by) => {
      const d = offsetDay(new Date(key + "T00:00:00"), by);
      go(view, d, false, true);
    },
  });
  const actions = workspacePlan && {
    plan: workspacePlan,
    busy,
    mutate,
    open: (task: Task, showGraph = false) => openTask(task.id, showGraph),
  };
  const destinationTask = taskView.current;

  function renderFooter(hintStatus?: string) {
    return <PlannerStatus prefs={prefs} dateKey={dateKey} section={section} view={view} hintStatus={hintStatus}
      openNotebookChat={openNotebookChat} openSettings={openSettings} />;
  }

  function renderWorkspace() {
    if (agents) return <AgentsWorkspaceView route={agents} runCommand={runCommand} />;
    if (section) return (
        <>
          <Settings section={section} navigate={openSettings} prefs={prefs} change={change} />
          {renderFooter()}
        </>
    );
    if (view === "goals") return <><Suspense fallback={<p role="status">Opening goals…</p>}><GoalsPage openPlugins={() => openSettings("plugins")} inspect={openTask} /></Suspense>{renderFooter()}</>;
    if (view === "habits") return <><Suspense fallback={<p role="status">Opening habits…</p>}><main className="notebook-main"><Habits today={dayKey(new Date())} timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone} inspect={openTask}/></main></Suspense>{renderFooter()}</>;
    if (view === "overview") return <><Suspense fallback={<p role="status">Opening overview…</p>}><OverviewPage update={mutate.updateTask} busy={busy} openDay={() => go("week", new Date(), true)} date={date} weekStart={prefs.weekStart} inspect={openTask}/></Suspense>{renderFooter()}</>;

    return (
        <Notebook
          backlogOpen={backlogOpen}
          backlogCount={windowPlan?.backlogCount}
          weeks={weeks}
          setWeeks={setWeeks}
          timeZone={timeZone}
          paused={!!taskView.current || !!palette || !!focusTarget || backlogOpen}
          filter={filter}
          changeFilter={changeFilter}
          view={view}
          date={date}
          days={days}
          focused={focused}
          selectDay={selectDay}
          focusTarget={focusTarget}
          finishFocus={() => {
            setFocusTarget(null);
            if (captureTarget.current === dateKey) {
              captureTarget.current = null;
              document.getElementById("day-" + dateKey)?.querySelector(".ProseMirror")
                ?.dispatchEvent(new Event("notebook-task"));
            }
          }}
          commands={() => setPalette("commands")}
          inspect={() => setPalette("tasks")}
          renderFooter={renderFooter}
          openSettings={openSettings}
          prefs={prefs}
          actions={actions}
          error={destinationTask ? "" : error}
          go={go}
          navigateParent={parent => {
            go(parent, date, false, false);
            document.querySelector<HTMLElement>("main")?.focus({ preventScroll: true });
            window.scrollTo(0, 0);
          }}
          shift={shift}
        />
    );
  }

  return (
    <NotebookNavigation.Provider value={{go:runCommand, help:() => openSettings("keybinds")}}>
      <Sidebar
        viewHref={v => plannerHref(v, date, false, filter)}
        view={view}
        date={date}
        go={go}
        settings={settingsOpen}
        settingsHref={settingsHref("appearance")}
        openSettings={() => openSettings()}
        pendingReview={inboxCounts.data?.needsAction ?? 0} agents={agents}
        prefs={prefs}
      />
      <NotebookReminderStatus
        active={!agents && !section && (view === "week" || view === "calendar" || !!destinationTask)}
        indicators={!destinationTask && view === "week" ? windowPlan?.reminderIndicators ?? [] : undefined}
        focusedTaskId={destinationTask?.id}
        tasks={data?.tasks} settings={() => openSettings("notifications")}>
        <ErrorBoundary
          label="This view"
          resetKey={agents ? `agents:${agents.page}:${agents.id ?? ""}` : section ? `settings:${section}` : `${view}:${dateKey}`}
        >
          {agents || section ? renderWorkspace() : (
            <div className="task-view-origin" inert={!!destinationTask}>
              {(!destinationTask || destinationTask.preserveWorkspace) && renderWorkspace()}
            </div>
          )}
        </ErrorBoundary>
        {destinationTask && <FocusedTask key={destinationTask.id} route={destinationTask} plan={fullPlan}
          open={taskView.open} close={taskView.close} openChat={openNotebookChat}
          openPlugins={() => openSettings("plugins")} mutate={mutate} busy={busy} error={error} day={dateKey} />}
        <ErrorBoundary label="Panel" resetKey={panel?.kind ?? "none"}>
          {panel?.kind === "chat" && <LazyChatbar />}
        </ErrorBoundary>
      </NotebookReminderStatus>
      {palette && <WorkspaceCommands scope={palette} review={()=>openAgents({page:"attention"})} prefs={prefs} tasks={data?.tasks ?? []}
        close={() => setPalette(null)} run={runCommand} help={() => openSettings("keybinds")}
        capture={startCapture}
        inspect={(task) => {
          if (section || agents) go(view, date, focused);
          openTask(task.id);
        }} />}
    </NotebookNavigation.Provider>
  );
}
export default function Planner(props: Parameters<typeof PlannerView>[0]) {
  return <QueryClientProvider client={queryClient}><PlannerView {...props} /></QueryClientProvider>;
}
