import { StrictMode, useEffect, useLayoutEffect, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { currentAgents } from "./agents-navigation.ts";
import { ErrorBoundary } from "./error-boundary.tsx";
import { subscribePreferenceChanges, usePreferences } from "./preference-store.ts";
import type { Preferences } from "./preferences.ts";

function applyAppearance({ theme, mode }: Preferences) {
  const root = document.documentElement;
  root.dataset.palette = theme;
  root.dataset.mode = mode;
  const color = getComputedStyle(root).backgroundColor;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
}

type Page = ComponentType<{ prefs: Preferences; change: (patch: Partial<Preferences>) => void }>;

function App({ Page }: { Page: Page }) {
  const prefs = usePreferences();
  useEffect(subscribePreferenceChanges, []);
  useLayoutEffect(() => {
    const update = () => applyAppearance(prefs);
    update();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [prefs]);
  return <Page prefs={prefs} change={usePreferences.setState} />;
}

// Vite can re-evaluate this entry while a notebook or chat is mounted.
const root:Root=import.meta.hot?.data.plannerRoot ?? createRoot(document.getElementById("root")!);
if(import.meta.hot)import.meta.hot.data.plannerRoot=root;
function mount(Page: Page) {
  root.render(
    <StrictMode>
      <ErrorBoundary label="The application">
        <App Page={Page} />
      </ErrorBoundary>
    </StrictMode>,
  );
}
const path = location.pathname.replace(/\/$/, "");
if (/^\/app\/shared\/[a-f0-9]{64}\/\d{4}-\d{2}-\d{2}$/.test(path)) {
  void import("./shared-day.tsx").then(({default:SharedDay})=>mount(SharedDay)).catch(()=>root.render(<p role="alert">Could not load the shared editor.</p>));
} else if (currentAgents() || ["/app", "/app/day", "/app/week", "/app/calendar", "/app/backlog", "/app/overview", "/app/habits", "/app/goals", "/app/settings"].includes(path)) {
  void import("./main.tsx").then(({ default: Planner }) => mount(Planner)).catch(() => {
    root.render(<main role="alert">Couldn’t load the planner. <button type="button" onClick={() => location.reload()}>Reload</button></main>);
  });
} else {
  void import("./landing/landing.tsx")
    .then(({ default: Landing }) => {
      root.render(
        <StrictMode>
          <ErrorBoundary label="The page">
            <Landing />
          </ErrorBoundary>
        </StrictMode>,
      );
    })
    .catch(() => {
      root.render(<main role="alert">Couldn’t load the page. <button type="button" onClick={() => location.reload()}>Reload</button></main>);
    });
}
