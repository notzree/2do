import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getLocalTimeZone } from "@internationalized/date";
import { BellOff, BellRing, Check, Clock3, Plus, Settings2 } from "lucide-react";
import type { Task } from "@2do/api/plan";
import type { ReminderRule, ReminderSettings } from "@2do/api/reminders";
import { Modal } from "./modal.tsx";
import { Button } from "./ui/button.tsx";
import { api } from "./query.ts";
import { PlannerDatePicker } from "./planner-date-picker.tsx";
import { localTime } from "./task-edits.ts";
import { prepareReminderChange, type ReminderChoice } from "./reminder-change.ts";
import {
  describeReminder,
  refreshReminderQueries,
  ruleReminder,
  shortTime,
} from "./reminder-display.ts";
import {
  deliveryPreview,
  fixedPresets,
  initialAnchor,
  localAlert,
  minutesAlert,
  relativeChoices,
  type Anchor,
  type ItemAlert,
} from "./reminder-times.ts";
import "./reminder-dialog.css";

type Props = {
  task: Task;
  rules: ReminderRule[];
  settings?: ReminderSettings;
  error?: string;
  retry: () => void;
  close: () => void;
  preferences: () => void;
  saved: (message: string) => void;
};

function useReminderChange({ task, saved }: Props) {
  const client = useQueryClient();
  const [extraId] = useState(() => crypto.randomUUID());
  return useMutation({
    scope: { id: "planner-writes" },
    mutationFn: async (choice: ReminderChoice) => {
      const write = prepareReminderChange(task, choice, extraId, Date.now());
      const params = { path: { id: write.id } };
      if (write.target === "task") await api.PATCH("/api/tasks/{id}", { params, body: write.body });
      else await api.PUT("/api/reminders/{id}", { params, body: write.body });
    },
    onSettled: async (_, error, choice) => {
      await refreshReminderQueries(client, choice.kind === "item");
      if (error || choice.kind === "toggle") return;
      const reminder = choice.reminder;
      saved(
        reminder === "inherit"
          ? "Using notification defaults"
          : reminder === null
            ? "Item reminder muted"
            : "Reminder set · " + describeReminder(reminder),
      );
    },
  });
}

function CurrentAlert({
  task,
  managed,
  save,
  busy,
}: {
  task: Task;
  managed?: ReminderRule;
  save: (choice: ReminderChoice) => void;
  busy: boolean;
}) {
  const reminder = managed ? ruleReminder(managed) : task.reminder;
  if (!reminder && task.reminder === undefined) return null;
  const Icon = reminder ? BellRing : BellOff;
  return (
    <div className="reminder-current">
      <Icon size={16} aria-hidden="true" />
      <div>
        <strong>
          {task.reminder === undefined && "Default · "}
          {reminder ? describeReminder(reminder) : "Item reminder muted"}
        </strong>
        {managed && (
          <small>
            {managed.deliveryNote ??
              (managed.nextAt === null
                ? "No upcoming alert"
                : "Next · " + shortTime(managed.nextAt))}
          </small>
        )}
      </div>
      {reminder && (
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => save({ kind: "item", reminder: null })}
        >
          Mute
        </Button>
      )}
      {task.reminder !== undefined && (
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => save({ kind: "item", reminder: "inherit" })}
        >
          Use default
        </Button>
      )}
    </div>
  );
}

const anchorLabel = { start: "Start", due: "Deadline", at: "Date & time" };
function sameTime(a: ItemAlert, b?: ItemAlert) {
  if (!b) return false;
  if (a.anchor === "at" || b.anchor === "at")
    return a.anchor === "at" && b.anchor === "at" && Date.parse(a.at) === Date.parse(b.at);
  return a.anchor === b.anchor && a.minutes === b.minutes;
}

type ChoiceProps = {
  task: Task;
  settings: ReminderSettings;
  current?: ItemAlert;
  busy: boolean;
  choose: (reminder: ItemAlert) => void;
};

function ReminderChoices(props: ChoiceProps) {
  const { task, settings, current, busy, choose } = props;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const available = relativeChoices(task);
  const [mode, setMode] = useState<Anchor>(() => {
    const initial = initialAnchor(task, current);
    return initial !== "at" &&
      !deliveryPreview(task, { anchor: initial, minutes: 0 }, settings, now).canSave
      ? "at"
      : initial;
  });
  const anchor = available.includes(mode) ? mode : "at";
  const zone = getLocalTimeZone();
  const presets =
    anchor === "at"
      ? fixedPresets(now, zone)
      : [0, 15, 60, 1440].map((m) => {
          const reminder = { anchor, minutes: m };
          return { reminder, label: describeReminder(reminder) };
        });
  return (
    <>
      {available.length > 1 && (
        <div className="reminder-anchors" role="group" aria-label="Reminder timing">
          {available.map((value) => (
            <Button
              key={value}
              size="xs"
              variant="ghost"
              aria-pressed={value === anchor}
              disabled={busy}
              onClick={() => setMode(value)}
            >
              {anchorLabel[value]}
            </Button>
          ))}
        </div>
      )}
      <div className="reminder-presets" role="group" aria-label="Set reminder">
        {presets.map(({ label, reminder }) => {
          const delivery = deliveryPreview(task, reminder, settings, now);
          const selected = sameTime(reminder, current);
          return (
            <Button
              key={label}
              size="sm"
              variant="ghost"
              disabled={busy || !delivery.canSave}
              aria-pressed={selected}
              onClick={() => choose(reminder)}
            >
              {selected ? <Check /> : <Clock3 />}
              <span>{label}</span>
              <small>{delivery.text}</small>
            </Button>
          );
        })}
      </div>
      <CustomReminder {...props} anchor={anchor} zone={zone} now={now} />
    </>
  );
}

function CustomReminder({
  task,
  settings,
  current,
  busy,
  choose,
  anchor,
  zone,
  now,
}: ChoiceProps & { anchor: Anchor; zone: string; now: number }) {
  const [at, setAt] = useState(current?.anchor === "at" ? localTime(current.at) : "");
  const [minutes, setMinutes] = useState(
    current && current.anchor !== "at" ? String(current.minutes) : "",
  );
  const custom = anchor === "at" ? localAlert(at, zone, now) : minutesAlert(anchor, minutes);
  const preview = custom.reminder && deliveryPreview(task, custom.reminder, settings, now);
  return (
    <form
      className="reminder-custom"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && custom.reminder && preview?.canSave) choose(custom.reminder);
      }}
    >
      {anchor === "at" ? (
        <PlannerDatePicker
          withTime
          label="Custom date & time"
          value={at}
          onChange={setAt}
          disabled={busy}
          required
        />
      ) : (
        <label>
          Minutes before {anchorLabel[anchor].toLowerCase()}
          <input
            type="number"
            min="0"
            max="43200"
            step="1"
            required
            disabled={busy}
            value={minutes}
            placeholder="30"
            onChange={(e) => setMinutes(e.target.value)}
          />
        </label>
      )}
      <Button type="submit" variant="default" disabled={busy || !preview?.canSave}>
        Set reminder
      </Button>
      <small role="status">
        {custom.error || preview?.text || "Local time"} · {zone}
      </small>
    </form>
  );
}

function OtherReminders({
  rules,
  save,
  busy,
}: {
  rules: ReminderRule[];
  save: (choice: ReminderChoice) => void;
  busy: boolean;
}) {
  if (!rules.length) return null;
  return (
    <details className="reminder-extras">
      <summary>Separate alerts · {rules.length}</summary>
      {rules.map((rule) => {
        const reminder = ruleReminder(rule);
        return (
          <div key={rule.id}>
            <span>{reminder ? describeReminder(reminder) : rule.title}</span>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => save({ kind: "toggle", rule })}
            >
              {rule.enabled ? "Pause" : "Resume"}
            </Button>
          </div>
        );
      })}
    </details>
  );
}

function ReminderPanel({
  task,
  settings,
  rules,
  adding,
  managed,
  current,
  save,
}: {
  task: Task;
  settings?: ReminderSettings;
  rules: ReminderRule[];
  adding: boolean;
  managed?: ReminderRule;
  current?: ItemAlert;
  save: ReturnType<typeof useReminderChange>;
}) {
  if (task.status !== "planned") return <p role="status">Reopen this task to set a reminder.</p>;
  if (!settings) return <p role="status">Loading notification settings…</p>;
  const busy = save.isPending;
  return (
    <>
      {settings.paused && (
        <p className="reminder-paused" role="status">
          Delivery is paused. Resume in Notifications before the alert time.
        </p>
      )}
      {!adding && <CurrentAlert task={task} managed={managed} save={save.mutate} busy={busy} />}
      <ReminderChoices
        key={adding ? "extra" : "item"}
        task={task}
        settings={settings}
        current={adding ? undefined : current}
        busy={busy}
        choose={(reminder) => save.mutate({ kind: adding ? "extra" : "item", reminder })}
      />
      {!adding && (
        <OtherReminders rules={rules.filter((r) => !r.managed)} save={save.mutate} busy={busy} />
      )}
    </>
  );
}

export default function ReminderDialog(props: Props) {
  const { task, settings, rules, close, error, retry, preferences } = props;
  const [adding, setAdding] = useState(false);
  const save = useReminderChange(props);
  const managed = rules.find((rule) => rule.managed);
  const current = (managed ? ruleReminder(managed) : task.reminder) ?? undefined;
  const busy = save.isPending;
  return (
    <Modal
      title={adding ? "Another reminder" : "Remind me"}
      className="reminder-dialog"
      close={close}
    >
      <p className="reminder-task">{task.title}</p>
      {error && (
        <p role="alert">
          {error}{" "}
          <Button size="xs" onClick={retry}>
            Retry
          </Button>
        </p>
      )}
      {!error && (
        <ReminderPanel
          task={task}
          settings={settings}
          rules={rules}
          adding={adding}
          managed={managed}
          current={current}
          save={save}
        />
      )}
      {save.error && <p role="alert">{save.error.message}</p>}
      <footer>
        <Button variant="ghost" size="xs" disabled={busy} onClick={preferences}>
          <Settings2 /> Notifications
        </Button>
        {(current || adding) && task.status === "planned" && (
          <Button variant="ghost" size="xs" disabled={busy} onClick={() => setAdding(!adding)}>
            {!adding && <Plus />}
            {adding ? "Back" : "Add another"}
          </Button>
        )}
      </footer>
    </Modal>
  );
}
