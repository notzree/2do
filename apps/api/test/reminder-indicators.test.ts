import { env, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import { itemReminderRows } from "../src/db/reminder-indicators.ts";
import { task } from "../src/interfaces/plan.ts";
import { planWindow } from "../src/interfaces/planning.ts";
import { itemRemindersResponse, remindersResponse } from "../src/interfaces/reminders.ts";

const delivery = {
  timeZone: "UTC",
  dayTime: "09:00",
  taskLead: 15,
  quietStart: "22:00",
  quietEnd: "08:00",
  paused: false,
};
const day = "2032-06-11";
const schedule = { type: "day", date: day };

function fixture() {
  const stub = env.USER_PLANNER.getByName(crypto.randomUUID());
  async function read(path: string, method = "GET", body?: object) {
    const response = await stub.fetch("https://planner.test/api/" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    });
    expect(response.ok).toBe(true);
    return response.json();
  }
  return {
    stub,
    read,
    create: async (title: string, data: object = {}) =>
      task.parse(await read("tasks", "POST", { title, schedule, ...data })),
    window: async () =>
      planWindow.parse(
        await read("planning/window?from=2032-06-07&to=2032-06-14&timeZone=UTC", "POST"),
      ),
  };
}

it("projects only the next enabled alert per visible task with matching quiet hours and pause semantics", async () => {
  const { create, read, window } = fixture();
  await read("reminders/settings", "PUT", delivery);
  const inherited = await create("Default lead");
  const deferred = await create("Quiet hours", { reminder: { anchor: "start", minutes: 120 } });
  const extra = await create("Multiple");
  await create("Explicitly muted", { reminder: null });
  await create("Outside", { schedule: { ...schedule, date: "2032-10-19" } });
  await create("Cancelled", { status: "cancelled", reminder: { anchor: "start", minutes: 5 } });
  for (const [at, enabled] of [
    ["08:10", true],
    ["08:20", true],
    ["08:05", false],
  ] as const)
    await read("reminders/" + crypto.randomUUID(), "PUT", {
      title: "Second alert",
      taskId: extra.id,
      enabled,
      trigger: { kind: "at", at: day + "T" + at + ":00Z" },
    });
  const { reminderIndicators } = await window();
  expect(reminderIndicators).toHaveLength(3);
  expect(reminderIndicators).toContainEqual({
    taskId: inherited.id,
    reminder: { anchor: "start", minutes: 15 },
    nextAt: Date.parse(day + "T08:45:00Z"),
  });
  expect(reminderIndicators).toContainEqual({
    taskId: deferred.id,
    reminder: { anchor: "start", minutes: 120 },
    nextAt: Date.parse(day + "T08:00:00Z"),
  });
  expect(reminderIndicators).toContainEqual({
    taskId: extra.id,
    reminder: { anchor: "at", at: day + "T08:10:00Z" },
    nextAt: Date.parse(day + "T08:10:00Z"),
  });
  expect((await window()).reminderIndicators).toEqual(reminderIndicators);
  const { rules } = remindersResponse.parse(await read("reminders"));
  const itemPath = "tasks/" + extra.id + "/reminders";
  const itemOnly = itemRemindersResponse.strict().parse(await read(itemPath));
  expect(itemOnly.settings).toEqual(delivery);
  expect(itemOnly.rules).toHaveLength(4);
  expect(itemOnly.rules.every((row) => row.taskId === extra.id)).toBe(true);
  expect(itemOnly.rules.filter((row) => !row.enabled)).toHaveLength(1);
  expect(itemOnly.rules).toEqual(
    expect.arrayContaining(rules.filter((row) => row.taskId === extra.id)),
  );
  expect((await fixture().stub.fetch("https://planner.test/api/" + itemPath)).status).toBe(404);
  for (const indicator of reminderIndicators) {
    const earliest = Math.min(
      ...rules
        .filter((rule) => rule.taskId === indicator.taskId && rule.enabled)
        .map((rule) => rule.nextAt ?? Infinity),
    );
    expect(indicator.nextAt).toBe(earliest);
  }
  await read("reminders/settings", "PUT", { ...delivery, paused: true });
  const paused = await window();
  expect(paused.reminderIndicators).toHaveLength(3);
  expect(
    paused.reminderIndicators.every((row) => row.nextAt === null && row.deliveryNote === "Paused"),
  ).toBe(true);
  expect((await fixture().window()).reminderIndicators).toEqual([]);
});

it("keeps reminder lookups bounded when a planner contains a thousand unrelated rules", async () => {
  const { create, read, window, stub } = fixture();
  const item = await create("Review", { reminder: { anchor: "start", minutes: 5 } });
  await runInDurableObject(stub, (_, ctx) => {
    const sql = ctx.storage.sql;
    const measure = () => {
      const cursor = itemReminderRows(sql, [item.id]);
      const rows = cursor.toArray();
      return { rows, reads: cursor.rowsRead };
    };
    const before = measure();
    sql.exec(
      `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < 1000)
      INSERT INTO task(id, document)
      SELECT printf('00000000-0000-4000-a000-%012d', n),
        json_set(?, '$.id', printf('00000000-0000-4000-a000-%012d', n), '$.schedule.date', '2035-01-01', '$.currentDay', '2035-01-01')
      FROM seq`,
      JSON.stringify(item),
    );
    sql.exec(`INSERT INTO reminder_rule(id, taskId, kind, document, generation)
      SELECT id, id, 'before', json_object('title', 'Future', 'taskId', id, 'enabled', json('true'),
        'trigger', json_object('kind','before','anchor','start','minutes',15)), 'fixture'
      FROM task WHERE id LIKE '00000000-0000-4000-a000-%'`);
    sql.exec(`INSERT INTO reminder_slot(ruleId, slot, taskId, anchor, due)
      SELECT id, taskId, taskId, 2051254800000, 2051253900000 FROM reminder_rule WHERE generation='fixture'`);
    const after = measure();
    expect(after.rows).toEqual(before.rows);
    expect(after.reads).toBeLessThanOrEqual(before.reads + 4);
    console.log("Reminder indicator index reads", { before: before.reads, after: after.reads });
  });
  const { reminderIndicators } = await window();
  const all = remindersResponse.parse(await read("reminders"));
  const focused = itemRemindersResponse.parse(await read("tasks/" + item.id + "/reminders"));
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  console.log("Reminder response bytes", {
    list: bytes(all),
    indicators: bytes(reminderIndicators),
    focused: bytes(focused),
  });
  expect(focused.rules).toHaveLength(1);
  expect(focused.rules[0].taskId).toBe(item.id);
  expect(bytes(focused)).toBeLessThan(bytes(all) / 100);
  expect(reminderIndicators).toHaveLength(1);
  expect(all.rules).toHaveLength(1001);
  expect(bytes(reminderIndicators)).toBeLessThan(bytes(all) / 100);
});
