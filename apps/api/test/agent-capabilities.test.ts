import { env } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import { openApiDocument } from "../src/routes/contract.ts";
import { operationEffect } from "../src/core/agent-approval.ts";
import { connectorAgentToolNames } from "../src/connectors/inbox-actions.ts";
import tools from "../src/mcp/tools.json";

const surfaces: Record<string, string[]> = {
  Habits: ["readHabits"],
  "Planning and statistics":["readCalendarRange","assignTaskDay","proposeSchedule","applySchedule","readScheduleChange","editSeries","readOverview","readPriorities"],
  "Tasks, graph and inspector": [
    "searchTasks",
    "listTasks",
    "getTask",
    "updateTask",
    "createTask",
    "deleteTask",
    "traverse",
    "addDependency",
    "removeDependency",
    "readTaskSummaries",
    "readTaskCapture",
    "readTaskDetails",
    "reorderSubtasks",
  ],
  "Notebook and carryover": [
    "readPage",
    "writePage",
    "readDayParagraphs",
    "editDayParagraph",
    "carryOverTasks",
    "readCarryoverSettings",
    "setCarryoverSettings",
  ],
  "Plugin workflows and reports": [
    "classifyTask",
    "listTaskPlugins",
    "setTaskPluginEnabled",
    "setTaskPluginSetting",
    "writeTaskSubtype",
    "setTaskPromptSkipped",
    "runPluginAction",
    "listPluginMetrics",
    "readMetricSeries",
    "getReportSettings",
    "setReportSettings",
  ],
  "Goals and history": [
    "listGoals",
    "createGoal",
    "updateGoal",
    "readGoalHistory",
    "readAllGoalHistory",
    "listPlannerGoals",
    "createPlannerGoal",
    "editPlannerGoal",
    "readGoalProgress",
  ],
  "Agents workspace and chat": [
    "listChats",
    "searchConversationContext",
    "linkWorkspaceItem",
    "listReview",
    "listRecentDecisions",
    "proposeTime",
    "proposeChanges",
    "requestCommentRevision",
    "askUser",
    "notifyUser",
    "listAgentInbox",
    "readAgentInboxItem",
  ],
  Reminders: [
    "previewItemReminder",
    "listReminders",
    "setReminder",
    "setReminderSettings",
    "deleteReminder",
    "snoozeReminder",
    "dismissReminder",
  ],
  "Connected accounts": [...connectorAgentToolNames],
};
const nonToolPaths: Record<string, string> = {
  recordPriorityFeedback: "direct comparisons and focus controls in Overview, reserved for the user",
  readPages: "batched browser reads of day documents",
  listTaskTags: "suggest existing tag names in task and habit editors",
  readPlanWindow: "bounded browser projection for the scrolling notebook",
  readItemReminders: "one task’s delivery settings and alerts in the browser reminder picker",
  previewHabit: "natural-language review in the habit composer",
  saveHabit: "reviewed habit composer submission; agents use createTask with recurrence",
  notebookComments: "batched notebook comment markers",
  openSharedDay: "focused day editor",
  inviteSharedDay: "owner's invitation control",
  revokeSharedDay: "owner's revoke access control",
  joinSharedDay: "redeem an invitation as a user",
  readSharedDaySession: "authenticate an editor tab",
  readSharedDayReferences: "show only the embedded labels",
  readSharedDayImage: "render a shared image",
  addSharedDayTask: "shared editor task form",
  connectSharedDay: "live editor connection",
  getChatModelSettings: "chat composer and Agent settings",
  setChatModel: "manual model selection in chat or settings",
  getAgentInboxCounts: "notebook sidebar attention badge",
  readAgentInboxItems: "batched conversation card reads",
  listAgentActivity: "authenticated Agents activity timeline",
  updateChat: "manage side-chat title and archive status",
  branchChat: "user-confirmed continuation from a Main chat exchange",
  reportChatMilestone: "human report action backed by the same operation as the native Flue tool",
  recordDeviceReceipt: "originating browser acknowledgement",
  health: "service health",
  openapi: "API discovery",
  planRevision: "cache validation",
  markAgentInboxItem: "inbox card or originating browser command",
  decideAgentInboxItem: "authenticated decision in Inbox or chat",
  readApprovalPolicy: "Agent settings",
  updateApprovalPolicy: "human permission settings",
  decideTime: "authenticated inbox decision",
  undoTime: "guarded time undo in the browser",
  testReminderDevice:"device delivery diagnostic",
  subscribeReminderPush: "device permission",
  unsubscribeReminderPush: "device subscription",
  uploadImage: "chat attachment picker",
  readImage: "owner-scoped image rendering",
  registerChat: "originating browser",
  authorizeConnection: "OAuth in the browser",
  completeConnection: "Google callback",
  recentWearableWorkouts: "private recent workout list in Connections",
  readFitnessCatalog: "activity catalog in Fitness settings",
  createFitnessActivity: "custom activity creation in Fitness settings",
  changeFitnessMapping: "provider type mapping in Fitness settings",
  setHealthOptions: "human recovery, chat and workout tracking settings",
  backfillWorkoutTasks: "explicit workout tracking for a selected date range in Connections",
  setMailSuggestions: "human content-access setting",
  setMailCapabilities: "human Gmail draft and send capability toggles in Agents settings",
  setGmailTriageFilter: "legacy human Gmail category filter setting",
  setGmailFilterConfig: "human granular Gmail category, label and noise filter settings",
  listGmailLabels: "Gmail label picker in Agents settings",
  readGmailAgentConnection: "agent connection settings",
  authorizeGmailAgent: "human Gmail search consent",
  completeGmailAgent: "Google callback for Gmail search",
  disconnectGmailAgent: "human Gmail search revocation",
  listAgentMemory: "memory settings and inspection",
  getEmailPlaybook: "Email Playbook rules and muted senders in Settings and Memory",
  upsertEmailPlaybookRule: "human Email Playbook rule creation and edits in Settings and Inbox cards",
  deleteEmailPlaybookRule: "human Email Playbook rule removal in Settings",
  muteEmailSender: "human sender muting in Email Playbook and Teach 2do cards",
  unmuteEmailSender: "human sender unmuting in Email Playbook",
  dismissEmailMuteSuggestion: "human dismissal of repeated-sender mute suggestion",
  setAgentMemory: "human automatic memory setting",
  updateHandlingMemory: "human standing handling instructions in Memory settings",
  editAgentPreference: "human memory correction",
  forgetAgentPreference: "human memory removal",
};

it("assigns each contracted product action to an agent tool or its user-facing entry point", () => {
  const catalog = tools.map((t) => t.name).sort();
  expect(Object.values(surfaces).flat().sort()).toEqual(catalog);
  const operations = Object.values(openApiDocument().paths ?? {})
    .flatMap((path) => Object.values(path ?? {}))
    .map((operation) => (operation as { operationId: string }).operationId)
    .sort();
  expect([...catalog, ...Object.keys(nonToolPaths)].sort()).toEqual(operations);
});
it("classifies every mutating planner tool before it reaches the command executor", () => {
  const interactions = new Set(["proposeChanges", "requestCommentRevision", "askUser", "notifyUser", "proposeTime", "linkWorkspaceItem"]);
  const queries = new Set(["searchTasks", "readTaskSummaries", "proposeSchedule", "readCalendarRange"]);
  for (const tool of tools) {
    if (
      tool.method.toUpperCase() === "GET" ||
      queries.has(tool.name) ||
      interactions.has(tool.name) ||
      connectorAgentToolNames.has(tool.name)
    )
      continue;
    expect(operationEffect(tool.name), tool.name).toBeTruthy();
  }
});

it("approves an existing sibling reorder without changing task dependencies", async () => {
  const planner = env.USER_PLANNER.getByName(crypto.randomUUID());
  const api = async (path: string, method = "GET", body?: object) => {
    const res = await planner.fetch("https://test/api/" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    });
    expect(res.ok, method + " " + path).toBe(true);
    return res.json<Record<string, unknown>>();
  };
  const parent = crypto.randomUUID(),
    a = crypto.randomUUID(),
    b = crypto.randomUUID();
  await api("tasks", "POST", { id: parent, title: "Project" });
  for (const [id, title] of [
    [a, "Draft"],
    [b, "Proofread"],
  ])
    await api("tasks", "POST", { id, parentId: parent, title });
  const before = [a, b].sort(),
    after = [...before].reverse();
  const changes = await api("agent/changes", "POST", {
    id: crypto.randomUUID(),
    title: "Reorder project subtasks",
    reason: "Requested new sequence",
    steps: [{ operation: "reorderSubtasks", args: { id: parent, requestBody: { before, after } } }],
  });
  expect(changes.status).toBe("pending");
  expect((await api("tasks/" + a)).siblingOrder).toBeUndefined();
  await api("agent/inbox/" + changes.id + "/decision", "POST", {
    version: changes.version,
    decision: "approve",
  });
  expect((await api("tasks/" + after[0])).siblingOrder).toBe(0);
  expect((await api("tasks/" + after[1])).siblingOrder).toBe(1);
  expect((await api("tasks")).edges).toEqual([]);
});
