import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { patchTask, type Task } from "@2do/api/plan";
import {
  previewReminder,
  reminderInput,
  type ReminderRule,
  type ReminderSettings,
} from "@2do/api/reminders";
import { prepareReminderChange } from "./reminder-change.ts";
import ReminderDialog from "./reminder-dialog.tsx";
import {
  describeReminder,
  groupReminders,
  notificationQuery,
  reminderIndicators,
  reminderStatus,
  refreshReminderQueries,
} from "./reminder-display.ts";
import { NotebookReminderStatus, ReminderPicker } from "./item-reminder.tsx";
import {
  calendarClock,
  fixedPresets,
  initialAnchor,
  localAlert,
  minutesAlert,
  relativeChoices,
} from "./reminder-times.ts";

const task: Task = {
  id: crypto.randomUUID(),
  title: "Study",
  revision: 6,
  completed: false,
  status: "planned",
  kind: "task",
  parentId: null,
  schedule: null,
  durationMinutes: null,
};
const now = Date.parse("2027-03-13T22:00:00Z");
const zone = "America/Toronto";
const settings: ReminderSettings = {
  timeZone: zone,
  paused: false,
  dayTime: "09:00",
  quietStart: "22:00",
  quietEnd: "08:00",
};
const first = {
  type: "fixed",
  pinned: true,
  start: "2027-03-14T13:00:00Z",
  end: "2027-03-14T14:00:00Z",
} as const;
const second = { ...first, start: "2027-03-15T13:00:00Z", end: "2027-03-15T14:00:00Z" };
const relative = { anchor: "start", minutes: 15 } as const;
const exact = { anchor: "at", at: first.start } as const;

it("never suggests an anchor that does not exist and respects an existing alert", () => {
  expect(relativeChoices(task)).toEqual(["at"]);
  expect(relativeChoices({ ...task, currentDay: "2027-03-14" })).toEqual(["at"]);
  expect(initialAnchor(task, relative)).toBe("at");
  const scheduled: Task = {
    ...task,
    workSessions: [second, first],
    due: { type: "day", date: "2027-03-16" },
  };
  expect(relativeChoices(scheduled)).toEqual(["start", "due", "at"]);
  expect(initialAnchor(scheduled)).toBe("due");
  expect(initialAnchor(scheduled, relative)).toBe("start");
  expect(initialAnchor(scheduled, exact)).toBe("at");
  expect(previewReminder(scheduled, relative, settings, calendarClock, now)).toMatchObject({
    at: Date.parse("2027-03-14T12:45:00Z"),
    note: null,
  });
  expect(
    previewReminder(scheduled, { anchor: "due", minutes: 60 }, settings, calendarClock, now),
  ).toMatchObject({ at: Date.parse("2027-03-16T12:00:00Z") });
});

it("resolves the device clock safely at both DST changes", () => {
  expect(localAlert("2027-03-14T02:30", zone, now)).toHaveProperty("error");
  expect(localAlert("2027-11-07T01:30", zone, now)).toHaveProperty("error");
  expect(localAlert("2027-03-13T17:00", zone, now)).toHaveProperty("error");
  expect(localAlert("2027-03-14T09:00", zone, now).reminder).toEqual({
    anchor: "at",
    at: "2027-03-14T13:00:00.000Z",
  });
  expect(fixedPresets(now, zone).map((p) => p.reminder.at)).toEqual([
    "2027-03-13T22:15:00.000Z",
    "2027-03-13T23:00:00.000Z",
    "2027-03-14T13:00:00.000Z",
  ]);
});

it("applies overnight quiet hours, bounded grace, folds, and pause state to shortcut previews", () => {
  const preview = (at: string, override?: Partial<ReminderSettings>) =>
    previewReminder(task, { anchor: "at", at }, { ...settings, ...override }, calendarClock, now);
  expect(preview("2027-03-14T11:30:00Z")).toMatchObject({
    at: Date.parse("2027-03-14T12:00:00Z"),
    note: "After quiet hours.",
  });
  expect(preview("2027-03-14T04:30:00Z")).toMatchObject({
    at: null,
    note: "Quiet hours cover this occurrence.",
  });
  expect(preview("2027-11-07T06:15:00Z", { quietEnd: "01:30" })).toMatchObject({
    at: Date.parse("2027-11-07T06:30:00Z"),
  });
  expect(preview(first.start, { paused: true })).toMatchObject({
    at: null,
    note: "Reminders are paused.",
  });
});

it("replaces the managed reminder by revision, separates mute from defaults and only adds alerts explicitly", () => {
  const id = crypto.randomUUID();
  for (const reminder of [relative, exact, null, "inherit"] as const) {
    const change = prepareReminderChange(task, { kind: "item", reminder }, id, now);
    expect(change).toEqual({
      target: "task",
      id: task.id,
      body: {
        revision: 6,
        ...(reminder === "inherit" ? { inheritReminder: true } : { reminder }),
      },
    });
    expect(patchTask.safeParse(change.body).success).toBe(true);
  }
  const extra = () => prepareReminderChange(task, { kind: "extra", reminder: exact }, id, now);
  expect(extra()).toEqual(extra());
  expect(extra()).toMatchObject({
    target: "rule",
    id,
    body: { taskId: task.id, trigger: { kind: "at", at: first.start } },
  });
  expect(reminderInput.safeParse(extra().body).success).toBe(true);
  expect(() =>
    prepareReminderChange(task, { kind: "item", reminder: exact }, id, +new Date(first.start)),
  ).toThrow("future time");
});

it("chooses the soonest enabled reminder across independent alerts without mixing tasks", () => {
  const rule: ReminderRule = {
    id: crypto.randomUUID(),
    taskId: task.id,
    title: "Test",
    enabled: true,
    nextAt: now,
    trigger: { kind: "before", anchor: "start", minutes: 15 },
  };
  const paused = { ...rule, enabled: false, id: crypto.randomUUID(), nextAt: null };
  const later = { ...rule, id: crypto.randomUUID(), nextAt: now + 5000 };
  const other = { ...rule, id: crypto.randomUUID(), taskId: crypto.randomUUID() };
  const groups = groupReminders([paused, later, rule, other]);
  expect(groups.get(task.id)).toEqual([rule, later, paused]);
  expect(groups.get(other.taskId)).toEqual([other]);
  const changed = prepareReminderChange(task, { kind: "toggle", rule: paused }, "ignored", now);
  expect(changed.body).toMatchObject({ enabled: true, taskId: task.id });
  expect(() =>
    prepareReminderChange(task, { kind: "toggle", rule: other }, "ignored", now),
  ).toThrow();
  expect(() =>
    prepareReminderChange(
      task,
      { kind: "toggle", rule: { ...rule, managed: true } },
      "ignored",
      now,
    ),
  ).toThrow();
  expect(describeReminder({ anchor: "due", minutes: 60 })).toBe("1 hour before deadline");
});

it("shows one-click timed choices on an unscheduled task, without a waiting-for-start form", () => {
  const noop = () => {};
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ReminderDialog
        task={task}
        settings={settings}
        rules={[]}
        retry={noop}
        close={noop}
        preferences={noop}
        saved={noop}
      />
    </QueryClientProvider>,
  );
  expect(html).toContain('aria-label="Remind me"');
  expect(html).toContain("In 15 minutes");
  expect(html).toContain("In 1 hour");
  expect(html).toContain("Tomorrow at 9");
  expect(html).toContain("Custom date");
  expect(html).not.toContain("before start");
  expect(html).not.toContain("before deadline");
});

it("supports an immediate lead and rejects invalid offsets before any request", () => {
  expect(minutesAlert("due", "")).toEqual({});
  expect(minutesAlert("start", "0")).toEqual({ reminder: { anchor: "start", minutes: 0 } });
  expect(minutesAlert("due", "43200")).toEqual({ reminder: { anchor: "due", minutes: 43200 } });
  for (const value of ["-1", "1.25", "43201", "oops"])
    expect(minutesAlert("start", value)).toHaveProperty("error");
});

it("renders the same accessible reminder state for bounded weeks and the full rules view", () => {
  const rule: ReminderRule = {
    id: crypto.randomUUID(),
    taskId: task.id,
    title: task.title,
    enabled: true,
    nextAt: now,
    trigger: { kind: "before", anchor: "start", minutes: 15 },
    managed: true,
  };
  const indicator = { taskId: task.id, reminder: relative, nextAt: now };
  expect(reminderIndicators(groupReminders([rule])).get(task.id)).toEqual(indicator);
  const signal = reminderStatus(task, indicator);
  expect(signal).toMatchObject({ active: true, muted: false, label: "15 min before start" });
  const client = new QueryClient();
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <NotebookReminderStatus active indicators={[indicator]} settings={() => {}}>
        <ReminderPicker task={task} />
      </NotebookReminderStatus>
    </QueryClientProvider>,
  );
  expect(html).toContain('data-active="true"');
  expect(html).toContain('aria-label="Remind me about Study · ' + signal.next + '"');
  expect(
    reminderStatus(task, { ...indicator, nextAt: null, deliveryNote: "Paused" }),
  ).toMatchObject({ active: false, muted: true });
});

it("invalidates cached window indicators even for independent alerts without a task revision", async () => {
  const client = new QueryClient();
  const full = ["planner", "tasks"];
  const window = [...full, "window", "2031-06-11"];
  const reminders = notificationQuery().queryKey;
  const item = notificationQuery(task.id).queryKey;
  expect(item).not.toEqual(reminders);
  expect(item).not.toEqual(notificationQuery(crypto.randomUUID()).queryKey);
  for (const key of [full, window, reminders, item]) client.setQueryData(key, {});
  await refreshReminderQueries(client);
  expect(client.getQueryState(window)?.isInvalidated).toBe(true);
  expect(client.getQueryState(reminders)?.isInvalidated).toBe(true);
  expect(client.getQueryState(item)?.isInvalidated).toBe(true);
  expect(client.getQueryState(full)?.isInvalidated).toBe(false);
  await refreshReminderQueries(client, true);
  expect(client.getQueryState(full)?.isInvalidated).toBe(true);
});
