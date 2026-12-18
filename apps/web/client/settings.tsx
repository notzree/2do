import { Button } from "./ui/button.tsx";
import { lazy, Suspense } from "react";
import { rememberPushScope } from "./push-scope.ts";
import { CarryoverSettings } from "./carryover.tsx";
import { Connections } from "./connections.tsx";
import {
  Bell,
  Bot,
  CalendarDays,
  Check,
  Keyboard,
  LogOut,
  Palette,
  Plug,
  Puzzle,
  Monitor,
  Moon,
  RotateCcw,
  Sun,
} from "lucide-react";
import {
  availableKeys,
  boundCommand,
  commands,
  defaultBindings,
  themes,
  type Preferences,
} from "./preferences.ts";
import { shortcuts } from "./vim.ts";
import { sections, type Section } from "./settings-sections.ts";
import "./settings.css";

const AgentSettings = lazy(() =>
  import("./agent-settings.tsx").then((m) => ({ default: m.AgentSettings })),
);

const NotificationSettings = lazy(() =>
  import("./agent-settings.tsx").then((m) => ({ default: m.NotificationSettings })),
);
const PluginSettings = lazy(() =>
  import("./plugin-settings.tsx").then((m) => ({ default: m.PluginSettings })),
);

const sectionIcons = {
  appearance: Palette,
  keybinds: Keyboard,
  calendar: CalendarDays,
  notifications: Bell,
  agent: Bot,
  connections: Plug,
  plugins: Puzzle,
};

const modes = [
  { id: "system", label: "System", Icon: Monitor },
  { id: "light", label: "Light", Icon: Sun },
  { id: "dark", label: "Dark", Icon: Moon },
] as const;

type Props = {
  prefs: Preferences;
  change: (patch: Partial<Preferences>) => void;
  section: Section;
  navigate: (section: Section, anchor?: string) => void;
};

function WorkspaceSettingsSection({ section, navigate }: Pick<Props, "section" | "navigate">) {
  switch (section) {
    case "notifications":
      return <NotificationSettings />;
    case "agent":
      return <AgentSettings />;
    case "connections":
      return <Connections />;
    case "plugins":
      return (
        <PluginSettings
          openGoals={(daily) => navigate("goals", daily ? "daily-targets" : undefined)}
        />
      );
    default:
      return (
        <footer className="preferences-note">
          <Monitor size={13} /> Appearance, shortcuts and week start apply on this device.
        </footer>
      );
  }
}

export function Settings({ prefs, change, section, navigate }: Props) {
  return (
    <main className="notebook-main settings-main" tabIndex={-1}>
      <div className="settings-paper">
        <div className="settings-heading">
          <h1>Settings</h1>
          <form
            action="/auth/logout"
            method="post"
            onSubmit={async (event) => {
              event.preventDefault();
              const form = event.currentTarget;
              try {
                await rememberPushScope("");
              } finally {
                form.submit();
              }
            }}
          >
            <Button type="submit" variant="ghost">
              <LogOut />
              Sign out
            </Button>
          </form>
        </div>
        <nav className="settings-nav" aria-label="Settings sections">
          {sections.map(({ id, title }) => {
            const Icon = sectionIcons[id];
            return (
              <button
                key={id}
                aria-current={section === id ? "page" : undefined}
                onClick={() => navigate(id)}
              >
                <Icon size={16} aria-hidden="true" />
                {title}
              </button>
            );
          })}
        </nav>
        <div className="settings-content">
          {section === "appearance" && (
            <>
              <section className="setting-row">
                <div>
                  <h2>Color mode</h2>
                </div>
                <div className="segments" role="group" aria-label="Color mode">
                  {modes.map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      aria-pressed={prefs.mode === id}
                      onClick={() => change({ mode: id })}
                    >
                      <Icon size={15} />
                      {label}
                    </button>
                  ))}
                </div>
              </section>
              <section className="theme-library">
                <h2>Color theme</h2>
                <div className="theme-grid" role="group" aria-label="Color theme">
                  {themes.map((theme) => (
                    <button
                      className="theme-card"
                      key={theme.id}
                      aria-label={theme.name}
                      aria-pressed={prefs.theme === theme.id}
                      onClick={() => change({ theme: theme.id })}
                    >
                      <span className="theme-cover" data-palette={theme.id} aria-hidden="true">
                        <span className="theme-rail">
                          <i />
                          <i />
                          <i />
                        </span>
                        <span className="theme-sheet">
                          <i />
                          <i />
                          <i />
                        </span>
                      </span>
                      <span className="theme-caption">
                        <span>
                          <strong>{theme.name}</strong>
                          <small>
                            <span className="light-variant">{theme.light}</span>
                            <span className="dark-variant">{theme.dark}</span>
                          </small>
                        </span>
                        <span className="choice-dot" aria-hidden="true">
                          {prefs.theme === theme.id && <Check size={12} strokeWidth={3} />}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            </>
          )}
          {section === "keybinds" && (
            <>
              <section className="setting-row">
                <div>
                  <h2>Vim mode</h2>
                  <p>
                    Use Normal and Insert modes in the notebook and Vim shortcuts across the
                    planner.
                  </p>
                </div>
                <label className="toggle">
                  <input
                    type="checkbox"
                    aria-label="Vim mode"
                    checked={prefs.keysEnabled}
                    onChange={(e) => change({ keysEnabled: e.target.checked })}
                  />
                  <span aria-hidden="true" />
                </label>
              </section>
              <section className="bindings-section">
                <div className="section-head">
                  <h2>Navigation shortcuts</h2>
                  <Button
                    size="xs"
                    className="reset-keys"
                    disabled={commands.every((c) => prefs.bindings[c.id] === c.key)}
                    onClick={() => change({ bindings: defaultBindings })}
                  >
                    <RotateCcw size={13} /> Reset bindings
                  </Button>
                </div>
                <p>
                  Press <kbd>g</kbd>, then the assigned key.
                </p>
                {commands.map(({ id, name }) => (
                  <label key={id} className="binding-row">
                    {name}
                    <span>
                      <kbd>g</kbd>
                      <select
                        aria-label={name + " shortcut"}
                        value={prefs.bindings[id]}
                        onChange={(e) =>
                          change({ bindings: { ...prefs.bindings, [id]: e.target.value } })
                        }
                      >
                        {availableKeys.map((k) => (
                          <option
                            key={k}
                            disabled={!!boundCommand(prefs.bindings, k) && prefs.bindings[id] !== k}
                          >
                            {k}
                          </option>
                        ))}
                      </select>
                    </span>
                  </label>
                ))}
              </section>
              <details className="shortcut-reference">
                <summary>Editor and planner key reference</summary>
                <dl className="shortcuts">
                  {shortcuts.map(([key, label]) => (
                    <div key={label}>
                      <dt>
                        <kbd>{key}</kbd>
                      </dt>
                      <dd>{label}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            </>
          )}
          {section === "calendar" && <CarryoverSettings />}
          {section === "calendar" && (
            <section className="setting-row">
              <div>
                <h2>First day of the week</h2>
                <p>
                  Set the first column of the calendar and the first page of the weekly notebook.
                </p>
              </div>
              <div className="segments" role="group" aria-label="First day of the week">
                {(["Sunday", "Monday"] as const).map((day, i) => (
                  <button
                    key={day}
                    aria-pressed={prefs.weekStart === i}
                    onClick={() => change({ weekStart: i === 0 ? 0 : 1 })}
                  >
                    {day}
                  </button>
                ))}
              </div>
            </section>
          )}
          <Suspense fallback={<p role="status">Loading settings…</p>}>
            <WorkspaceSettingsSection section={section} navigate={navigate} />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
