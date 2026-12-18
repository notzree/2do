// Keep the requested IDs on the outside of the join. A busy planner can have
// years of managed rules, one per repeat, plus unrelated mail subscriptions.
export function itemReminderRows(sql: SqlStorage, ids: string[]) {
  return sql.exec<{
    taskId: string;
    id: string;
    document: string;
    managed: number;
    due: number | null;
    anchor: number | null;
    snooze: number | null;
  }>(
    `SELECT r.id, r.taskId, r.document,
      m.ruleId IS NOT NULL AS managed, s.due, s.anchor,
      (SELECT min(n.snooze) FROM reminder_notice n INDEXED BY reminder_notice_rule
        WHERE n.ruleId = r.id AND n.snooze IS NOT NULL) AS snooze
    FROM json_each(?) wanted
      CROSS JOIN reminder_rule r INDEXED BY reminder_rule_task
      LEFT JOIN reminder_managed m ON m.ruleId = r.id
      LEFT JOIN reminder_slot s ON s.ruleId = r.id AND s.slot = r.taskId
    WHERE r.taskId = wanted.value AND r.kind IN ('at', 'before')
    ORDER BY r.taskId, managed DESC, r.id`,
    JSON.stringify(ids),
  );
}
