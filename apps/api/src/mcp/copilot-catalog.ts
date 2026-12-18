export const dayPlanningToolName = "readDayPlanningContext";

const plannerToolsAtBaseline = [
  "searchTasks", "getTask", "readTaskDetails", "createTask", "updateTask", "deleteTask",
  "traverse", "addDependency", "removeDependency", "reorderSubtasks",
  "readPage", "writePage", "readDayParagraphs", "editDayParagraph",
  "readCarryoverSettings", "setCarryoverSettings", "carryOverTasks",
  "listTaskPlugins", "setTaskPluginEnabled", "setTaskPluginSetting", "writeTaskSubtype", "runPluginAction",
  "listPluginMetrics", "readMetricSeries", "listGoals", "createGoal", "updateGoal", "readGoalHistory",
  "listPlannerGoals", "createPlannerGoal", "editPlannerGoal", "readGoalProgress",
  "proposeTime", "proposeChanges", "askUser", "notifyUser", "listAgentInbox", "readAgentInboxItem",
  "listChats", "linkWorkspaceItem", "searchConversationContext",
  "listReminders", "setReminder", "deleteReminder", "snoozeReminder", "dismissReminder",
  "setReminderSettings", dayPlanningToolName,
];

const plannerToolPrefix = "mcp__planner__";
const additionalPlannerToolsAtBaseline = [
  "requestCommentRevision", "getReportSettings", "setReportSettings", "readAllGoalHistory",
  "listReview", "listRecentDecisions", "readTaskSummaries", "setTaskPromptSkipped",
  "readTaskCapture", "classifyTask", "listTasks",
];

// Preserve the original model-facing prefix. Register later tools at the end,
// regardless of whether Flue discovers them as native tools or over MCP.
const appendedToolNames = [
  "mcp__gmail__readRequestedGmail",
  "reportMilestoneToMain",
  "rememberPreference",
  "forgetPreference",
  ...["previewItemReminder","readCalendarRange","assignTaskDay","readOverview","proposeSchedule","applySchedule","readScheduleChange","editSeries"].map(name=>plannerToolPrefix+name),
  "readHandlingInstructions",
  "updateHandlingInstructions",
  "listEmailPlaybookRules",
  "upsertEmailPlaybookRule",
  "deleteEmailPlaybookRule",
  "muteEmailSender",
  "mcp__google__proposeEmailDraft",
  "mcp__google__proposeEmailReply",
  "mcp__planner__readHabits",
  "mcp__planner__readPriorities",
];

export const copilotPlannerTools = [
  ...plannerToolsAtBaseline,
  ...appendedToolNames.filter((name) => name.startsWith(plannerToolPrefix))
    .map((name) => name.slice(plannerToolPrefix.length)),
];

const toolPosition = new Map([
  "task", "activate_skill", "showWorkspace", "recallPreferences",
  ...plannerToolsAtBaseline.map((name) => plannerToolPrefix + name),
  "mcp__google__guideGoogleConnection",
  "mcp__google__connectionStatus",
  "mcp__google__disconnectProvider",
  "mcp__google__readRecoveryDays",
  "mcp__google__calendarSyncDirections",
  "mcp__google__getCalendarLink",
  "mcp__google__setCalendarLink",
  "mcp__google__deletePublishedEvent",
  ...additionalPlannerToolsAtBaseline.map((name) => plannerToolPrefix + name),
  "rankBriefTasks",
  ...appendedToolNames,
].map((name, index) => [name, index]));

function position(tool: unknown) {
  const definition = tool as { name?: unknown; function?: { name?: unknown } } | null;
  const name = definition?.function?.name ?? definition?.name;
  return typeof name === "string" ? toolPosition.get(name) ?? toolPosition.size : toolPosition.size;
}

export function orderCopilotToolDefinitions(tools: unknown[]) {
  return [...tools].sort((first, second) => position(first) - position(second));
}
