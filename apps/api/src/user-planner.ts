import { reportingDay } from "./interfaces/plugin-reports.ts";
import { GoalClassification } from "./core/goal-classification.ts";
import { Recurrences } from "./core/recurrences.ts";
import { Habits } from "./core/habits.ts";
import { priorityRoutes } from "./routes/priorities.ts";
import { PriorityStore } from "./db/priorities.ts";
import { PlannerPriorities } from "./core/priorities.ts";
import { habitRoutes } from "./routes/habits.ts";
import { PlannerOverview } from "./core/overview.ts";
import {PlanningSchedules} from "./core/planning-schedules.ts";
import { planningRoutes } from "./routes/planning.ts";
import { PlannerWindows } from "./core/plan-window.ts";
import { PlanWindowStore } from "./db/plan-window.ts";
import { serveSharedPage } from "./routes/shared-session.ts";
import { paragraphEdit } from "./interfaces/shared-day.ts";
import { connectorOrigin, gmailAgentConnectionName } from "./connectors/auth.ts";
import { parse as parseSchema } from "valibot";
import type { AgentEventKind, HandlingChange, RoutineInput, RoutineSource } from "./interfaces/agent-events.ts";
import { gmailRoutineResult } from "./interfaces/gmail-routine.ts";
import { gmailRoutineSource } from "./connectors/gmail-routine-source.ts";
import { RoutineRuns } from "./core/routine-runs.ts";
import { EmailRoutines } from "./core/email-routines.ts";
import { routineMessage } from "./agents/routine-message.ts";
import { MailAttention, type MailArrival } from "./core/mail-attention.ts";
import { EmailIntakeLedger, migrateEmailIntake } from "./db/email-intake.ts";
import type { EmailPipelineDependencies } from "./agents/email-pipeline.ts";
import { findOpenMeetingSlots } from "./agents/email-slots.ts";
import type { IncomingEmail } from "./interfaces/incoming-email.ts";
import { WorkoutTracking } from "./core/workout-tracking.ts";
import { FitnessImports } from "./db/fitness-import.ts";
import { FitnessCatalogDatabase } from "./db/fitness-catalog.ts";
import { FitnessCatalog } from "./core/fitness-catalog.ts";
import { fitnessRoutes } from "./routes/fitness-catalog.ts";
import type { ChangeFitnessMapping } from "./interfaces/fitness-catalog.ts";
import type { RecordedWorkout, WorkoutSweepWindow } from "./interfaces/connectors.ts";
import type { WorkspaceInput } from './agents/workspace-runtime.ts';
import type { reportMilestone } from './interfaces/agents-workspace.ts';
import type { z as workspaceZod } from 'zod';
import {WorkspaceDelivery} from './core/workspace-delivery.ts';
import { ChatTitles, generateChatTitle } from "./core/chat-titles.ts";
import { AgentsWorkspace } from './core/agents-workspace.ts';
import { AgentMemory } from "./core/agent-memory.ts";
import { agentMemoryRoutes } from "./routes/agent-memory.ts";
import type { MemorySource, MemoryTopic, PreferenceInput } from "./interfaces/agent-memory.ts";
import { commentReferenceTool } from "./mcp/comment-reference.ts";
import { dayPlanningContext, planningDayInterval } from "./mcp/planning-context.ts";
import { acknowledgementToolError } from "./mcp/connection.ts";
import { agentsWorkspaceRoutes } from './routes/agents-workspace.ts';
import { Temporal } from "@js-temporal/polyfill";
import { chatCalendar } from "./agents/chat-calendar.ts";
import {plannerOwner, publicChat, sideConversation} from "./agents/chat-identity.ts";
import { commentTools } from "./interfaces/notebook-comment-tools.ts";
import { connectionGuide, guideTool } from "./connectors/connection-guide.ts";
import { runElicitingTool, UnsupportedElicitation, type ElicitationRound } from "./mcp/elicitation-client.ts";
import type { ConnectionGuideKind } from "./interfaces/connectors.ts";
import { stableInboxKey, digestUuid as taskUuid } from "./core/agent-keys.ts";
import { constantTimeEqual } from "./core/constant-time.ts";
import { defaultChatModel } from "./interfaces/chats.ts";
import type { ConnectorEnv } from "./connectors/connection.ts";
import { PlannerReminders } from "./core/reminders.ts";
import { reminderRoutes } from "./routes/reminders.ts";
import { agentInboxRoutes, type InboxCaller } from "./routes/agent-inbox.ts";
import {
  AgentInbox,
  publicInboxItem,
  type AgentContext,
  type Execution,
} from "./core/agent-inbox.ts";
import { operationEffect, resolvedEffects } from "./core/agent-approval.ts";
import { installChangeCapture, beginChangeCapture, endChangeCapture } from "./db/agent-diff.ts";
import type { InboxCommand } from "./db/schema.ts";
import type { GroupedChanges, InboxChange, InboxItem } from "./interfaces/agent-inbox.ts";
import { connectorAgentToolNames, executeInboxConnector } from "./connectors/inbox-actions.ts";
import { HTTPException } from "hono/http-exception";
import { Carryover } from "./core/carryover.ts";
import { carryoverRoutes } from "./routes/carryover.ts";
import { PlannerGoals } from "./core/goals.ts";
import { GoalDatabase } from "./db/goals.ts";
import { goalRoutes } from "./routes/goals.ts";
import { clairicExtractor, type TitleExtractor } from "./extractors/clairic.ts";
import { ExtractionQueue } from "./db/subtype-extraction.ts";
import { SubtypeExtraction } from "./core/subtype-extraction.ts";
import { DurableObject } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migratePlanner } from "./db/migrate.ts";
import { ClefClassifier } from "./classifiers/clef.ts";
import { SharedDays } from "./core/shared-days.ts";
import { sharedDayRoutes } from "./routes/shared-days.ts";
import { Notebook } from "./core/notebook.ts";
import { AgentCalendarReceipts, type CalendarExpectation } from "./core/agent-calendar-receipts.ts";
import { fieldsFor, PlannerCalendars, type ExportResult } from "./core/calendar-sync.ts";
import type { Task, CreateTask } from "./interfaces/plan.ts";
import type { CalendarEvent } from "./interfaces/connectors.ts";
import { Planner, PlannerError } from "./core/planner.ts";
import { CoreClassification } from "./core/task-classification.ts";
import { TaskPlugins } from "./core/task-plugins.ts";
import { TaskSummaries } from "./core/task-summaries.ts";
import { Review } from "./core/review.ts";
import { SqlitePlannerDatabase } from "./db/planner.ts";
import { PlannerImages } from "./db/planner-images.ts";
import { goalLinks, inboxRows, sideChats, taskCaptures } from "./db/schema.ts";
import { SqliteTaskPluginDatabase } from "./db/task-plugins.ts";
import type { CommitTaskWrite } from "./interfaces/database.ts";
import type { CoreClassifier } from "./interfaces/core-classifier.ts";
import { plannerScopeHeader } from "./interfaces/notebook.ts";
import { plannerMcpHandler, plannerToolRequest } from "./mcp/server.ts";
import { budgetingPlugin } from "./plugins/budgeting.ts";
import { fitnessPlugin } from "./plugins/fitness.ts";
import { productivityPlugin } from "./plugins/productivity.ts";
import { nutritionPlugin } from "./plugins/meal.ts";
import { mealEstimator } from "./plugins/meal-workflow.ts";
import type { EffectHandler } from "./interfaces/plugin-workflows.ts";
import { PluginReports } from "./core/plugin-reports.ts";
import { pluginReportRoutes } from "./routes/plugin-reports.ts";
import { chatRoutes } from "./routes/chats.ts";
import { imageRoutes } from "./routes/images.ts";
import { notebookRoutes } from "./routes/notebook.ts";
import { plannerApi } from "./routes/planner-api.ts";
import { plannerRoutes } from "./routes/tasks.ts";
import { taskSummaryRoutes } from "./routes/task-summaries.ts";
import { reviewRoutes } from "./routes/review.ts";

const calendarDeleteRequest = "calendar:delete:";
const calendarDeletionLock = "calendar:deleting:";
// Durable Object alarm retries back off from 2s to 64s over six attempts.
const maxAlarmRetryDelayMs = 64_000;

export class UserPlanner extends DurableObject<Env> {
  private readonly store = drizzle(this.ctx.storage);
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      await migratePlanner(this.store);
      this.sharedDays.migrate();
      this.reminders.migrate();
      migrateEmailIntake(this.ctx.storage.sql);
      this.recurrences.migrate();
      this.overview.migrate();
      this.priorityStore.migrate();
      this.ctx.storage.transactionSync(() => this.planWindows.migrate());
      this.upgradeInboxTimeTriggers();
      installChangeCapture(this.ctx.storage);
      await this.commitTaskWrite(() => this.plugins.workflows.migrate());
    });
  }
  private readonly chatTitles = new ChatTitles(this.ctx.storage.sql);
  private readonly emailLedger = new EmailIntakeLedger(this.ctx.storage.sql);
  private readonly workspace = new AgentsWorkspace(this.ctx.storage.sql);
  private readonly memory = new AgentMemory(this.ctx.storage.kv);
  private readonly db = new SqlitePlannerDatabase(this.store);
  private readonly priorityStore = new PriorityStore(this.ctx.storage.sql);
  private readonly planWindows = new PlanWindowStore(this.ctx.storage.sql);
  private readonly images = new PlannerImages(
    this.store,
    this.env.NOTEBOOK_IMAGES,
    this.ctx.id.toString(),
  );
  private readonly fitnessCatalog = new FitnessCatalog(new FitnessCatalogDatabase(this.ctx.storage.kv));
  private readonly pluginDb = new SqliteTaskPluginDatabase(this.store, this.fitnessCatalog, this.ctx.storage.kv);
  private readonly plugins = new TaskPlugins(
    this.db,
    this.pluginDb,
    [nutritionPlugin, fitnessPlugin(this.fitnessCatalog), budgetingPlugin, productivityPlugin],
    undefined,
    this.createEffects(),
    (task, definition, subtype, text) => this.extraction?.enqueue(task, definition, subtype, text),
  );
  private readonly extractor = this.createExtractor();
  private readonly extraction: SubtypeExtraction | undefined =
    this.extractor &&
    new SubtypeExtraction(new ExtractionQueue(this.store), this.db, this.plugins, this.extractor);
  private readonly classifier = this.createClassifier();
  private readonly goalDatabase = new GoalDatabase(this.store);
  private readonly goalClassification = this.classifier && this.extractor &&
    new GoalClassification(this.goalDatabase, this.plugins, this.classifier, this.extractor);
  private readonly classification: CoreClassification | undefined =
    this.classifier &&
    new CoreClassification(this.db, this.plugins, this.classifier, this.classificationBatchSize(), task=>{
      if(!task.recurrence)return;
      for(const row of this.ctx.storage.sql.exec<{document:string}>("SELECT document FROM task WHERE json_extract(document,'$.seriesId')=? AND json_extract(document,'$.title')=?",task.id,task.title).toArray())
        this.plugins.inheritTypes(task,JSON.parse(row.document));
    }, this.extractor && this.goalClassification ? {
      extract: this.extractor,
      apply: (task, context, fields, raw, outline) => this.planner.applyCapture(task, context, fields, raw, outline),
      goals: this.goalClassification,
      tagLabels: () => this.db.tagLabels(),
    } : undefined);
  private readonly planner: Planner = new Planner(
    this.db,
    (task, previous, rawInput, classify, change) => {
      if (previous) this.guardCalendarDeletion(task.id);
      if (previous && task.kind !== previous.kind) {
        if (task.kind === "event" && this.store.select({id: goalLinks.goalId}).from(goalLinks).where(eq(goalLinks.taskId, task.id)).get())
          throw new PlannerError(409, "Unlink the supporting goals before converting this task to an event.");
        this.plugins.changeKind(previous, task.kind);
      }
      if(previous && previous.completed!==task.completed) this.ctx.storage.sql.exec("UPDATE workout_task_link SET completedHere=0 WHERE taskId=? AND completedHere=1",task.id);
      this.recurrences.changed(task,previous);
      this.overview.changed(task,previous);
      this.reminders.taskChanged(task);
      this.calendars.guard(task, previous);
      this.plugins.workflows.taskChanged(task, previous);
      if (this.calendars.processingImport) return;
      if (task.title === previous?.title && task.kind === previous?.kind) {
        if (this.extractor && this.classifier) this.pluginDb.protectCaptureEdit(task, previous, change?.action === "rename" ? change.patch : undefined);
        return;
      }
      if (previous) this.extraction?.queue.cancelTask(task.id);
      if (previous && rawInput === undefined)
        this.store
          .update(taskCaptures)
          .set({ currentInput: false })
          .where(eq(taskCaptures.taskId, task.id))
          .run();
      if (classify === false) {
        if (previous) this.pluginDb.cancelClassification(task.id);
        return;
      }
      if (this.classification) {
        const context = change?.action === "create" ? change.input.titleContext : undefined;
        const timeZone = change?.action === "create" ? change.input.timeZone ?? context?.timeZone ?? this.planner.titleZone() : this.planner.titleZone(task.id);
        this.classification.enqueue(task, Date.now(), rawInput, change && this.extractor && (change.action === "create" || change.extractCore !== false) ? {
          ...change, revision: task.revision, timeZone, referenceDate: context?.referenceDate ?? reportingDay(timeZone),
          defaultDate: context?.defaultDate ?? previous?.currentDay ?? undefined,
        } : undefined);
      }
      else if (previous) this.pluginDb.supersedeCaptureInput(task.id);
    },
    (id) => {
      const capture =
        id && this.store.select().from(taskCaptures).where(eq(taskCaptures.taskId, id)).get();
      return (capture && capture.document.timeZone) || this.pluginDb.reports.timeZone();
    },
    (id) => {this.guardCalendarDeletion(id);this.recurrences.removed(id);this.overview.removed(id);},
    (goalId, taskId) => this.goals.support(goalId, taskId),
  );
  private readonly recurrences:Recurrences = new Recurrences(this.ctx.storage.sql,this.planner,(source,target)=>{
    this.plugins.inheritTypes(source,target);
    if (target.kind === "task") {
      for (const goalId of this.goalDatabase.contributions(source.id)) this.goals.support(goalId, target.id);
    }
  });
  private readonly overview = new PlannerOverview(this.ctx.storage.sql,this.plugins,()=>this.pluginDb.reports.timeZone());
  private readonly scheduling = new PlanningSchedules(this.planner,this.ctx.storage.kv,this.recurrences);
  private readonly tracking = new WorkoutTracking(
    this.ctx.storage.sql,
    this.db,
    this.planner,
    this.plugins,
    () => this.inbox,
  );
  private readonly fitnessImports = new FitnessImports(this.store, this.fitnessCatalog, (id) =>
    this.tracking.remove(id),
  );
  private mapFitnessType(mapping: ChangeFitnessMapping) {
    const type = this.fitnessCatalog.map(mapping);
    if (mapping.provider !== "google-health") return;
    const grant = this.ctx.storage.kv.get<{ account: string; since: number | null }>("workout-tracking");
    const epoch = this.fitnessImportEpoch();
    const subscriptions = grant?.since != null && epoch
      ? this.plugins.connectorSubscriptions("google-health.workout", 1, new Map([["fitness", epoch]]))
      : [];
    if (this.fitnessImports.remap(type, (row, day, account) => {
      if (grant?.account === account && epoch && this.tracking.hasLink(row.id))
        for (const sub of subscriptions) this.tracking.project(row, day, sub, epoch);
    })) this.db.advanceRevision();
  }
  setWorkoutTracking(account: string, since: number | null) {
    this.ctx.storage.kv.put("workout-tracking", { account, since });
    if (since === null) {
      this.ctx.storage.sql.exec(
        "UPDATE agent_inbox SET status='stale' WHERE status='pending' AND id IN (SELECT question FROM workout_task_link WHERE state='review')",
      );
      this.ctx.storage.sql.exec("DELETE FROM workout_task_link WHERE state='review'");
    }
  }

  connectorSignInProvider() {
    const owner = this.workspaceDelivery.owner() ?? this.ctx.id.name;
    if (!owner || !this.env.USER_PLANNER.idFromName(owner).equals(this.ctx.id)) return null;
    if (owner.startsWith("workos:")) return "workos";
    if (/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com\/[^/]+$/.test(owner)) return "access";
    return null;
  }

  async rememberConnectorOwner(owner: string) {
    if (this.env.USER_PLANNER.idFromName(owner).toString() !== this.ctx.id.toString())
      throw new PlannerError(403, "Planner changed.");
    await this.commitTaskWrite(() => this.workspaceDelivery.remember(owner));
  }
  fitnessImportEpoch() {
    return this.pluginDb.installations().get("fitness") ?? null;
  }
  applyWorkoutPage(
    account: string,
    epoch: string,
    scan: string,
    rows: RecordedWorkout[],
    fullSweepComplete: boolean,
    window?: WorkoutSweepWindow,
    trackSince?: number,
  ) {
    return this.commitTaskWrite(() => {
      if (this.fitnessImportEpoch() !== epoch) return false;
      const completedScan = this.ctx.storage.kv.get<{ account: string; scan: string; epoch: string }>(
        "workout-completed-scan",
      );
      if (completedScan?.account === account && completedScan.epoch === epoch && completedScan.scan === scan)
        return true;
      const grant = this.ctx.storage.kv.get<{ account: string; since: number | null }>(
        "workout-tracking",
      );
      const since =
        grant?.account === account && grant.since === trackSince ? trackSince : undefined;
      const subs =
        since === undefined
          ? []
          : this.plugins.connectorSubscriptions(
              "google-health.workout",
              1,
              new Map([["fitness", epoch]]),
            );
      if (
        this.fitnessImports.apply(
          account,
          scan,
          rows,
          fullSweepComplete,
          this.pluginDb.reports.timeZone(),
          window,
          (row, day) => {
            if (since !== undefined && (Date.parse(row.start) >= since || this.tracking.hasLink(row.id)))
              for (const sub of subs) this.tracking.project(row, day, sub, epoch);
          },
        )
      )
        this.db.advanceRevision();
      if (fullSweepComplete || window?.complete)
        this.ctx.storage.kv.put("workout-completed-scan", { account, epoch, scan });
      return true;
    });
  }
  backfillWorkouts(account: string, from: string, to: string) {
    return this.commitTaskWrite(() => {
      const grant = this.ctx.storage.kv.get<{ account: string; since: number | null }>(
        "workout-tracking",
      );
      const epoch = this.fitnessImportEpoch();
      if (grant?.account !== account || grant.since === null || !epoch) return null;
      const rows = this.fitnessImports.range(account, from, to);
      if (rows.length > 500)
        throw new PlannerError(400, "Choose a shorter range with at most 500 workouts.");
      const subs = this.plugins.connectorSubscriptions(
        "google-health.workout",
        1,
        new Map([["fitness", epoch]]),
      );
      let newItems = 0;
      for (const row of rows)
        for (const sub of subs) if (this.tracking.project(row, row.day, sub, epoch)) newItems++;
      if (newItems) this.db.advanceRevision();
      return { examined: rows.length, newItems };
    });
  }
  recentWearableWorkouts() {
    return this.fitnessImportEpoch() ? this.fitnessImports.recent() : [];
  }
  clearWearableWorkouts(account: string) {
    return this.commitTaskWrite(() => {
      this.ctx.storage.kv.delete("workout-tracking");
      this.ctx.storage.kv.delete("workout-completed-scan");
      if (this.fitnessImports.clear(account)) this.db.advanceRevision();
    });
  }

  private readonly calendars: PlannerCalendars = new PlannerCalendars(
    this.store,
    this.planner,
    (taskId, account, icalUid) => this.emailLedger.setCalendarIcalUid(taskId, account, icalUid),
  );

  private guardCalendarDeletion(id: string) {
    if (this.ctx.storage.kv.get<number>(calendarDeletionLock + id) !== undefined)
      throw new PlannerError(409, "This event is being deleted from 2do and Google Calendar.");
  }

  calendarLinkStatus(id: string) {
    return this.calendars.status(id);
  }
  async publishCalendar(
    id: string,
    account: string,
    enabled: boolean,
    expected?: { revision: number; status: string },
    receiptId?: string,
  ) {
    try {
      await this.commitTaskWrite(() => {
        if (receiptId && this.calendarReceipts.state(receiptId)) return;
        if (
          expected &&
          (this.db.task(id)?.revision !== expected.revision ||
            this.calendars.status(id) !== expected.status)
        )
          throw new PlannerError(409, "This calendar event changed.");
        const link = this.calendars.link(id);
        this.calendars.publish(id, account, enabled);
        if (enabled) this.ctx.storage.kv.put("agent-calendar:enabled:" + account, true);
        if (receiptId && enabled) {
          const current = this.calendars.link(id)!;
          this.calendarReceipts.remember({
            receiptId,
            taskId: id,
            remoteId: current.remoteId,
            account,
            expected: fieldsFor(this.db.task(id))!,
            revision: this.db.task(id)?.revision,
          });
        }
        if (link && !enabled) {
          this.calendarReceipts.cancel(account, link.remoteId);
          this.ctx.storage.kv.delete(calendarDeleteRequest + link.remoteId);
          this.ctx.storage.kv.delete(calendarDeletionLock + id);
        }
      });
      return true;
    } catch (error) {
      if (error instanceof PlannerError) return false;
      throw error;
    }
  }
  async importCalendar(account: string, generation: string, events: CalendarEvent[]) {
    await this.commitTaskWrite(() => {
      const revision=this.planner.revision();
      this.calendars.importPage(account,generation,events);
      if(this.planner.revision()!==revision)this.ctx.storage.kv.put("planning:calendar-dirty",true);
    });
  }
  finishCalendarImport(account: string, generation: string) {
    return this.commitTaskWrite(()=>{
      const revision=this.planner.revision();
      const more=this.calendars.finishImport(account,generation);
      if(this.planner.revision()!==revision)this.ctx.storage.kv.put("planning:calendar-dirty",true);
      if(!more && this.ctx.storage.kv.get("planning:calendar-dirty")){
        this.scheduling.calendarChanged();
        this.ctx.storage.kv.delete("planning:calendar-dirty");
      }
      return more;
    });
  }
  async cancelCalendarDeletions(account?: string) {
    await this.commitTaskWrite(() => {
      this.calendarReceipts.cancel(account);
      for (const prefix of [calendarDeleteRequest, calendarDeletionLock])
        for (const [key] of this.ctx.storage.kv.list({ prefix })) this.ctx.storage.kv.delete(key);
    });
  }
  private async requireCalendarExport(account: string) {
    const key = "agent-calendar:enabled:" + account;
    let enabled = this.ctx.storage.kv.get<boolean>(key);
    if (enabled === undefined) {
      const binding = (this.env as unknown as ConnectorEnv).GOOGLE_CONNECTION;
      const state = await binding
        .getByName("google-calendar/" + this.ctx.id.toString())
        .calendarExportState();
      // A concurrent disconnect or authorization change wins over this first-read backfill.
      enabled =
        this.ctx.storage.kv.get<boolean>(key) ?? (state?.account === account && !!state.enabled);
      this.ctx.storage.kv.put(key, enabled);
    }
    if (!enabled)
      throw new PlannerError(
        409,
        "Calendar export is disabled. Enable export or unlink the event first.",
      );
  }
  async setCalendarExportEnabled(account: string, enabled: boolean) {
    await this.commitTaskWrite(() => {
      this.ctx.storage.kv.put("agent-calendar:enabled:" + account, enabled);
      if (!enabled) this.calendarReceipts.cancel(account);
    });
  }
  async requestCalendarDeletion(id: string, account: string, revision: number, receiptId?: string) {
    return this.commitTaskWrite(() => {
      if (receiptId && this.calendarReceipts.state(receiptId)) return true;
      const link = this.calendars.link(id);
      if (
        !link?.base ||
        link.account !== account ||
        link.origin !== "planner" ||
        this.db.task(id)?.revision !== revision
      )
        return false;
      if (receiptId)
        this.calendarReceipts.remember({
          receiptId,
          taskId: id,
          remoteId: link.remoteId,
          account,
          expected: null,
        });
      this.ctx.storage.kv.put(calendarDeleteRequest + link.remoteId, revision);
      return true;
    });
  }
  async beginCalendarDeletion(id: string, remoteId: string, revision: number) {
    return this.commitTaskWrite(() => {
      if (
        this.calendars.link(id)?.remoteId !== remoteId ||
        this.ctx.storage.kv.get<number>(calendarDeleteRequest + remoteId) !== revision ||
        this.db.task(id)?.revision !== revision
      )
        return false;
      // Keep the revision stable across the Google DELETE and any retry after a lost response.
      this.ctx.storage.kv.put(calendarDeletionLock + id, revision);
      return true;
    });
  }
  calendarExports(account: string, after: string) {
    return this.calendars.exportPage(account, after).map((row) => ({
      ...row,
      deleteRevision: this.ctx.storage.kv.get<number>(calendarDeleteRequest + row.link.remoteId),
    }));
  }
  async finishCalendarExport(
    id: string,
    remoteId: string,
    before: Task | null,
    result: ExportResult,
  ) {
    await this.commitTaskWrite(() => {
      const link = this.calendars.link(id);
      if (link?.remoteId !== remoteId) return;
      if (
        result.kind === "deleted" &&
        (!before || this.ctx.storage.kv.get<number>(calendarDeletionLock + id) !== before.revision)
      )
        throw new PlannerError(409, "The calendar deletion is no longer reserved.");
      this.ctx.storage.kv.delete(calendarDeletionLock + id);
      const revision=this.planner.revision();
      this.calendars.settle(id, remoteId, before, result);
      if(revision!==this.planner.revision())this.scheduling.calendarChanged();
      this.calendarReceipts.resolve(
        id,
        remoteId,
        link.account,
        result,
        this.calendars.status(id) === "conflict",
        before?.revision,
      );
      this.ctx.storage.kv.delete(calendarDeleteRequest + remoteId);
    });
  }
  private readonly sharedDays = new SharedDays(
    this.ctx,
    (this.env as unknown as { WORKOS_COOKIE_PASSWORD?: string; GOOGLE_TOKEN_KEY?: string }).WORKOS_COOKIE_PASSWORD ??
      (this.env as unknown as { GOOGLE_TOKEN_KEY?: string }).GOOGLE_TOKEN_KEY,
  );
  rememberJoinedSharedDay(owner: string, day: string) {
    this.ctx.storage.kv.put(`shared:joined:${owner}:${day}`, true);
  }
  hasJoinedSharedDay(owner: string, day: string) {
    return this.ctx.storage.kv.get<boolean>(`shared:joined:${owner}:${day}`) === true;
  }
  forgetJoinedSharedDay(owner: string, day: string) {
    this.ctx.storage.kv.delete(`shared:joined:${owner}:${day}`);
  }
  private readonly commitTaskWrite: CommitTaskWrite = (write) => this.transaction(write);
  private async scheduleNextAlarm(txn: DurableObjectTransaction, armed: number | null, previousDue?: number | null) {
    const due = this.nextDue();
    if (due === armed) return;
    // Keep an imminent wake or retry. A distant wake can belong to a different queue
    // even when this write (or cold start) left the earliest deadline unchanged.
    if (due !== null && due === previousDue && armed !== null) {
      const latestRetry = Math.max(Date.now(), due) + maxAlarmRetryDelayMs;
      if (armed <= latestRetry) return;
    }
    if (due === null) await txn.deleteAlarm();
    else await txn.setAlarm(due);
  }
  private async transaction<T>(write: () => T | Promise<T>): Promise<T> {
    const result = await this.ctx.storage.transaction(async (txn) => {
      const armed = await txn.getAlarm();
      const previousDue = armed === null ? undefined : this.nextDue();
      const result = await write();
      await this.scheduleNextAlarm(txn, armed, previousDue);
      return result;
    });
    this.sharedDays.flush();
    return result;
  }
  private upgradeInboxTimeTriggers() {
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DROP TRIGGER IF EXISTS inbox_time_update");
      this.ctx.storage.sql.exec(`CREATE TRIGGER inbox_time_update AFTER UPDATE OF status ON time_proposal WHEN NEW.status <> 'duplicate'
        BEGIN
          UPDATE agent_inbox
          SET status = CASE
            WHEN NEW.status = 'accepted' AND json_type(NEW.document, '$.calendarTarget') = 'object' THEN 'queued'
            WHEN NEW.status = 'accepted' THEN 'applied'
            ELSE NEW.status
          END,
          due = CASE
            WHEN NEW.status = 'accepted' AND json_type(NEW.document, '$.calendarTarget') = 'object' THEN NULL
            WHEN json_extract(document, '$.conversation') IS NOT NULL
              OR EXISTS(SELECT 1 FROM agent_item_link WHERE item = NEW.id AND ownsComment = 1)
            THEN unixepoch() * 1000
            ELSE NULL
          END
          WHERE id = NEW.id;
        END`);
      this.ctx.storage.sql.exec("DROP TRIGGER IF EXISTS inbox_time_delete");
      this.ctx.storage.sql.exec(`CREATE TRIGGER inbox_time_delete AFTER DELETE ON time_proposal WHEN OLD.status = 'pending'
        BEGIN
          UPDATE agent_inbox
          SET status = 'stale',
          due = CASE
            WHEN json_extract(document, '$.conversation') IS NOT NULL
              OR EXISTS(SELECT 1 FROM agent_item_link WHERE item = OLD.id AND ownsComment = 1)
            THEN unixepoch() * 1000
            ELSE NULL
          END
          WHERE id = OLD.id;
        END`);
    });
  }
  private readonly workspaceDelivery = new WorkspaceDelivery(this.workspace,this.ctx.storage,this.commitTaskWrite,this.env,
    (id,key) => this.routineRuns.settle(id,key));
  private readonly carryover = new Carryover(
    this.store,
    this.planner,
    this.ctx.storage.kv,
    () => this.pluginDb.reports.timeZone(),
    (id) => this.ctx.storage.kv.get<number>(calendarDeletionLock + id) !== undefined,
  );
  private readonly goals = new PlannerGoals(this.goalDatabase, this.db, this.plugins, this.goalClassification);
  private readonly review = new Review(
    this.store,
    this.planner,
    (id) => {
      const link = this.calendars.link(id);
      if (!link) return;
      return {
        account: link.account,
        remoteId: link.remoteId,
        status: link.origin === "google" ? "imported" : link.conflict ? "conflict" : "linked",
      };
    },
    (proposal, task) => {
      const target = proposal.calendarTarget!;
      if (this.ctx.storage.kv.get<boolean>("agent-calendar:enabled:" + target.account) !== true)
        throw new PlannerError(409, "Calendar export changed. Review current export settings.");
      this.calendarReceipts.remember({
        receiptId: proposal.id,
        taskId: task.id,
        account: target.account,
        remoteId: target.remoteId,
        expected: fieldsFor(task)!,
        revision: task.revision,
      });
      this.store
        .update(inboxRows)
        .set({ status: "queued", due: null })
        .where(eq(inboxRows.id, proposal.id))
        .run();
    },
  );
  private readonly inbox: AgentInbox = new AgentInbox(this.store, this.ctx.storage, this.review, {
    commentOwner: item => this.workspace.comments.owner(item),
    linkReplacement: (chat,previous,item) => this.workspace.linkCommentRevision(chat,previous,item),
    transaction: (write) => this.transaction(write),
    run: (command, preview) => this.runAgentChange(command, preview),
    trackCalendar: (receiptId, expectations) => {
      for (const item of expectations) this.calendarReceipts.remember({ ...item, receiptId });
    },
    onDecision:(id,answer)=>{if(id.startsWith('workout-')) this.tracking.decide(id,answer,this.ctx.storage.kv.get<{since:number|null}>('workout-tracking')?.since!=null);},
    onApplied: (id, changes) => {
      const taskIds = changes.flatMap(({ field }) => {
        const match = /^task ([^ ]+)/.exec(field);
        return match ? [match[1]] : [];
      });
      if (taskIds.length) this.emailLedger.recordAppliedInboxItem(id, taskIds);
    },
    onRejected: (id, doc) => {
      this.emailLedger.recordRejectedInboxItem(id, doc.emailMeta?.sender);
    },
    group: (input, context) => this.groupAgentChanges(input, context),
    deliver: async (row) => {
      const continuation = row.document.continuation;
      if (row.status === "queued" && continuation && row.document.providerAnswer) {
        try {
          if (row.document.expiresAt && Date.parse(row.document.expiresAt) <= Date.now())
            throw new UnsupportedElicitation(
              "This connector interaction expired. Start a new connection request.",
            );
          const result = continuation.gmail
            ? await this.gmailSearchConnection().resumeGmailRead(continuation, row.document.providerAnswer)
            : await runElicitingTool(this.googleGuide(), continuation, {
            continuation,
            reply: row.document.providerAnswer,
          });
          if (result.kind === "failed") throw new UnsupportedElicitation(result.text);
          await this.commitTaskWrite(() => this.inbox.finishElicitation(row.id, result));
        } catch (error) {
          if (!(error instanceof UnsupportedElicitation)) throw error;
          await this.commitTaskWrite(() => this.inbox.failElicitation(row.id, error.message));
        }
        return "awaiting-provider";
      }
      if (row.status === "queued") {
        const command = row.document.command!;
        return executeInboxConnector(
          this.env,
          this.ctx.id.toString(),
          command.operation,
          command.args,
          row.id,
        );
      } else {
        const mail = row.document.mailResult;
        if (mail) {
          const owner = row.document.conversation;
          if (!owner || this.env.USER_PLANNER.idFromName(owner).toString() !== this.ctx.id.toString())
            throw new Error("Gmail results require the original Main conversation.");
          const connected = this.ctx.storage.kv.get("gmail-agent-history-generation") === mail.generation;
          await this.workspaceDelivery.admit(owner, "me", {
            idempotencyKey: "gmail-result:" + row.id,
            message: { kind: "signal", type: "gmail_search_result",
              body: connected ? mail.data : "Gmail access ended before results could be delivered.",
              attributes: { itemId: row.id, ...(connected && mail.next && {
                mailTurn: mail.next.turn, mailPage: String(mail.next.page), mailGeneration: mail.generation,
              }) } },
          }, true);
          return;
        }
        const commentChat = this.workspace.comments.owner(row.id);
        const owner = this.workspaceDelivery.owner() ?? (row.document.conversation && plannerOwner(row.document.conversation));
        const conversation = commentChat && owner ? sideConversation(owner,commentChat) : row.document.conversation;
        if (!conversation) return;
        const { resumeInboxConversation } = await import("./agents/inbox-resume.ts");
        await resumeInboxConversation({
          ...publicInboxItem(row),
          conversation,
        }, async (target,input)=>{
          const owner=plannerOwner(target);
          const chat=target.startsWith("routine:")?target.slice(0,target.indexOf(":",8)):target.startsWith("side:")?target.slice(5,41):"me";
          await this.workspaceDelivery.admit(owner,chat,input,!!commentChat);
        });
      }
    },
  });
  private readonly calendarReceipts = new AgentCalendarReceipts(
    this.ctx.storage.kv,
    (id, ok, reason) => this.inbox.settleProvider(id, ok, reason),
  );
  calendarActionReceipt(id: string) {
    return this.calendarReceipts.state(id);
  }
  private readonly routineRuns = new RoutineRuns(this.ctx.storage.sql);
  private readonly reminders = new PlannerReminders(
    this.ctx.storage,
    this.db,
    (input) => {
      this.inbox.publish("notification", input);
    },
    this.env,
    this.ctx.id.toString(),
    undefined,
    async(owner,id,instruction,day,zone,event,admissionKey=id)=>{
      const kind = event?.kind ?? "schedule.fired";
      const standing = await this.commitTaskWrite(() => {
        this.workspaceDelivery.remember(owner);
        // Retries of a given occurrence must deliver identical Flue input.
        return this.ctx.storage.sql.exec<{handling:string}>(
          "UPDATE reminder_routine_run SET handling=coalesce(handling,?) WHERE id=? RETURNING handling",
          this.memory.instructionsFor(kind), id).toArray()[0]?.handling;
      });
      if (standing === undefined) return;
      if (event?.source) {
        const adapter = this.routineSources.get(event.source);
        if (!adapter || adapter.kind !== kind) throw new Error("Unknown routine input source.");
        if (event.epoch === undefined || !adapter.authorized(event.epoch)) return;
        const sql = this.ctx.storage.sql;
        const active = () => adapter.authorized(event.epoch!) && !this.reminders.settings().paused &&
          sql.exec("SELECT 1 FROM reminder_routine_run WHERE id=? AND due IS NOT NULL", id).toArray().length > 0;
        const saved = sql.exec<{decision:string|null}>("SELECT decision FROM reminder_routine_run WHERE id=?",id).one().decision;
        await adapter.execute({id,event,instructions:standing,active,saved,checkpoint:json => this.commitTaskWrite(() => {
          if (!active()) throw new Error("Routine run is inactive.");
          sql.exec("UPDATE reminder_routine_run SET decision=? WHERE id=?",json,id);
        })});
        return;
      }
      const mail = kind === "email.received" ? this.emailRoutines.live(id) : undefined;
      if (kind === "email.received" && !mail) return;
      if (mail?.action === "notify-fixed") {
        await this.finishMailRoutine(id, {title:mail.ruleTitle ?? "Gmail notification", body:instruction, due:null});
        return;
      }
      await this.workspaceDelivery.admit(owner, "routine:" + id, {
        idempotencyKey:admissionKey, message:routineMessage(instruction,day,zone,event,standing),
      });
    },
    this.routineRuns,
  );
  private buildRoutes(commit: CommitTaskWrite, extractor?: TitleExtractor) {
    return plannerApi<InboxCaller>()
      .route("/", agentInboxRoutes(this.inbox))
      .route("/", agentsWorkspaceRoutes(this.workspace,this.store,this.inbox,commit,(id,owner)=>this.workspaceDelivery.requireMainMessage(id,owner)))
      .route(
        "/",
        agentMemoryRoutes(this.memory, {
          suggestedMutes: () => this.emailLedger.suggestedMutes(),
          onMutedSendersChanged: (senders) => this.syncGmailMutedSenders(senders),
          onDismissMuteSuggestion: (sender) => this.emailLedger.dismissMuteSuggestion(sender),
        }),
      )
      .route("/", reminderRoutes(this.reminders, commit))
      .route("/", priorityRoutes(new PlannerPriorities(this.priorityStore)))
      .route("/", habitRoutes(new Habits(this.recurrences.habits, this.planner), commit, extractor))
      .route("/", planningRoutes(this.planner,this.scheduling,this.recurrences,this.overview,commit,
        new PlannerWindows(this.planWindows, this.planner, this.recurrences, this.reminders)))
      .route("/", carryoverRoutes(this.carryover, commit))
      .route("/", goalRoutes(this.goals, commit))
      .route(
        "/",
        reviewRoutes(
          this.review,
          commit,
          (id) => this.inbox.markStale(id),
          async (taskId) => {
            const link = this.calendars.link(taskId);
            if (link?.origin === "planner") await this.requireCalendarExport(link.account);
          },
          (id,conversation,replaces) => this.inbox.attachReview(id,conversation,replaces),
        ),
      )
      .route(
        "/",
        pluginReportRoutes(new PluginReports(this.plugins.workflows.reports, this.plugins), () =>
          this.overview.reconcileDeadlines(this.db.tasks()),
        ),
      )
      .route("/", fitnessRoutes(
        this.fitnessCatalog,
        () => this.fitnessImportEpoch() !== null,
        () => this.fitnessImports.types(),
        (mapping) => this.mapFitnessType(mapping),
        commit,
      ))
      .route("/", taskSummaryRoutes(new TaskSummaries(this.plugins,
        this.classification && commit === this.commitTaskWrite ? () => commit(() => {}) : undefined,
      )))
      .route(
        "/",
        plannerRoutes(
          this.planner,
          this.plugins,
          commit,
          this.classification,
          (id) => this.calendars.status(id),
          extractor,
          (id) => this.emailLedger.provenanceForTask(id),
        ),
      )
      .route("/", chatRoutes(this.store,this.workspace,commit))
      .route(
        "/",
        notebookRoutes(
          new Notebook(this.store, this.planner, commit, this.plugins, this.goals, extractor, this.classification),
        ),
      )
      .route("/", sharedDayRoutes(this.sharedDays, commit))
      .route("/", imageRoutes(this.images));
  }
  private readonly routes = this.buildRoutes(this.commitTaskWrite, this.extractor);
  // Both preview and commit use the same validated route with all its domain hooks.
  // This route set runs inside the caller's transaction. Inference, provider I/O and
  // storage alarms run outside rehearsal, so a displayed edit has reproducible effects.
  private readonly changeRoutes = this.buildRoutes(async (write) => write());

  private async runAgentChange(command: InboxCommand, preview: boolean): Promise<Execution> {
    const execute = async () => {
      const changes: InboxChange[] = [];
      const taskTitles: Record<string, string> = {};
      const calendars = new Map<string, CalendarExpectation>();
      const required = new Set<Execution["effects"][number]>();
      let needsReview = false;
      for (const step of command.steps ?? [command]) {
        const result = await this.runAgentStep(step, preview);
        changes.push(...result.changes);
        for (const [id, title] of Object.entries(result.taskTitles ?? {})) taskTitles[id] ??= title;
        for (const calendar of result.calendars ?? []) calendars.set(calendar.remoteId, calendar);
        for (const effect of result.effects) required.add(effect);
        if (result.review) needsReview = true;
      }
      return {
        changes,
        ...(Object.keys(taskTitles).length && { taskTitles }),
        effects: Array.from(required).sort(),
        review: needsReview,
        calendars: [...calendars.values()],
      };
    };
    if (!preview) return execute();
    const previewed = await this.ctx.storage.transaction(async (txn) => {
      const result = await execute();
      txn.rollback();
      return result;
    });
    for (const account of new Set(previewed.calendars.map((c) => c.account)))
      await this.requireCalendarExport(account);
    return previewed;
  }

  private async runAgentStep(command: InboxCommand, preview: boolean): Promise<Execution> {
    const effect = operationEffect(command.operation);
    if (!effect || !command.url || !command.method)
      throw new PlannerError(409, "Unknown planner change.");
    const settings = () =>
      command.operation === "setCarryoverSettings"
        ? this.carryover.settings()
        : command.operation === "setReminderSettings"
          ? this.reminders.settings()
          : ["setReminder", "deleteReminder", "snoozeReminder", "dismissReminder"].includes(
                command.operation,
              )
            ? this.reminders.reviewState(
                String(command.args.id),
                (command.args.requestBody as { occurrence?: string } | undefined)?.occurrence,
              )
            : undefined;
    const before = settings() ?? null;
    const taskId = typeof command.args.id === "string" ? command.args.id : undefined;
    const existingTask = taskId && this.db.task(taskId);
    // Rebase on unrelated task edits. The transaction compares the actual changed fields
    // with the stored preview before it can commit, including their old values.
    const requestBody =
      !preview && command.operation === "updateTask" && existingTask
        ? {
            ...(command.args.requestBody as Record<string, unknown>),
            revision: existingTask.revision,
          }
        : command.args.requestBody;
    beginChangeCapture(this.ctx.storage);
    const response = await this.changeRoutes.fetch(
      new Request(command.url, {
        method: command.method,
        headers: { "content-type": "application/json" },
        ...(requestBody !== undefined && { body: JSON.stringify(requestBody) }),
      }),
      { viewerConversation: this.ctx.storage.kv.get<string>("agent:routing-owner"), captureDate: command.captureDate },
    );
    if (!response.ok) {
      const { error } = await response.json<{ error?: string }>();
      throw new HTTPException(response.status as 409, {
        message: error ?? "Planner change failed.",
      });
    }
    const { changes, taskTitles } = endChangeCapture(this.ctx.storage);
    // The anchored command verifies the old text and writes exactly one paragraph.
    // Compare that paragraph on approval even if a collaborator edited a different one.
    if (command.operation === "editDayParagraph") {
      const edit = paragraphEdit.parse(requestBody);
      for (const change of changes) {
        if (change.field === "day_page " + command.args.date + " · content") {
          change.field = "day_page " + command.args.date + " · paragraph " + edit.anchor;
          change.before = edit.expectedText;
          change.after = edit.text;
        }
      }
    }
    const after = settings() ?? null;
    if (JSON.stringify(before) !== JSON.stringify(after))
      changes.push({ field: command.operation, before, after });
    const effects = resolvedEffects(effect, changes, (id) =>
      ["linked", "conflict"].includes(this.calendars.status(id)),
    );
    const calendars: CalendarExpectation[] = [];
    const ids = new Set(
      changes.flatMap(({ field }) => {
        const match = /^task ([^ ]+)(?: · (title|kind|schedule))?$/.exec(field);
        return match ? [match[1]] : [];
      }),
    );
    for (const id of ids) {
      const link = this.calendars.link(id);
      if (link?.origin !== "planner") continue;
      if (this.ctx.storage.kv.get("agent-calendar:enabled:" + link.account) === false)
        throw new PlannerError(
          409,
          "Calendar export is disabled. Enable export or unlink the event first.",
        );
      const task = this.db.task(id),
        expected = fieldsFor(task);
      if (task && !expected)
        throw new PlannerError(409, "Unlink the event before removing its calendar schedule.");
      const previous: Record<string, unknown> = { ...task };
      for (const change of changes) {
        if (change.field === "task " + id && change.before) Object.assign(previous, change.before);
        else if (change.field.startsWith("task " + id + " · "))
          previous[change.field.split(" · ")[1]] = change.before;
      }
      const destination = { account: link.account, event: link.remoteId };
      changes.push({
        field: "Linked calendar event " + id,
        before: { ...destination, title: previous.title, schedule: previous.schedule },
        after: expected
          ? { ...destination, ...expected }
          : { ...destination, sync: "detached", providerEvent: "retained" },
      });
      calendars.push({
        account: link.account,
        remoteId: link.remoteId,
        taskId: id,
        expected: expected ?? null,
        detach: !task,
        revision: task?.revision,
      });
    }
    const fixed =
      existingTask &&
      existingTask.schedule?.type === "fixed" &&
      command.operation === "updateTask" &&
      (command.args.requestBody as Record<string, unknown>)?.schedule !== undefined;
    const changesFixedTime=changes.some(change=>change.field.endsWith(" · schedule") && (change.before as Task["schedule"])?.type==="fixed");
    return { changes, taskTitles, effects, calendars, review: changesFixedTime || !!fixed || effects.includes("external") || (command.operation==="setReminder" && ["routine","gmail"].includes((requestBody as {trigger?:{kind?:string}})?.trigger?.kind ?? "")) };
  }
  private prepareTaskCreate(args: Record<string, unknown>, digest: string, context: AgentContext) {
    const body = args.requestBody as Partial<CreateTask>;
    body.id ??= taskUuid(digest);
    if (!context.conversation || context.conversation.startsWith("routine:")) return;

    // Freeze the capture day at admission. Approval and retries may happen on another day.
    const zone = context.calendar?.timeZone ?? this.planner.titleZone();
    const day = context.calendar?.date ?? Temporal.Now.plainDateISO(zone).toString();
    body.titleContext = { timeZone: zone, referenceDate: day, ...body.titleContext };
    if ((body.kind ?? "task") === "task" && !body.backlog && body.schedule === undefined && !body.due) {
      body.schedule = { type: "day", date: body.titleContext.defaultDate ?? day };
    }
    return day;
  }

  private async groupAgentChanges(
    input: GroupedChanges,
    context: AgentContext,
  ): Promise<InboxItem> {
    const steps: InboxCommand[] = [];
    for (const [index, step] of input.steps.entries()) {
      if (!operationEffect(step.operation))
        throw new HTTPException(400, {
          message: "This operation cannot run in a local change group.",
        });
      let request;
      try {
        request = plannerToolRequest(step.operation, step.args);
      } catch {
        throw new HTTPException(400, { message: "Invalid arguments for " + step.operation });
      }
      const captureDate = step.operation === "createTask"
        ? this.prepareTaskCreate(step.args, await stableInboxKey([input.id, index]), context)
        : undefined;
      steps.push({ ...step, method: request.method, url: request.url, captureDate });
    }
    const key = await stableInboxKey(["group", input.id, context.conversation]);
    return this.inbox.request(
      "group-" + key,
      { operation: "proposeChanges", args: {}, steps },
      context,
      { title: input.title, body: input.reason, expiresAt: input.expiresAt },
    );
  }
  async finishReminderBrief(jobId: string, order: number[]) {
    return this.commitTaskWrite(() => this.reminders.finishBrief(jobId, order));
  }

  private gmailSearchConnection() {
    const env = this.env as unknown as ConnectorEnv;
    return env.GOOGLE_CONNECTION.getByName(gmailAgentConnectionName(this.ctx.id.toString()));
  }
  async recordGmailApproval(encoded: string) {
    const question: Extract<ElicitationRound, { kind: "question" }> = JSON.parse(encoded);
    return JSON.stringify(await this.publishGmailQuestion(question));
  }
  // In-flight Gmail objects can call either RPC shape during a rolling deployment.
  // Derive the owner from this planner, including for callers that omitted it.
  async publishGmailQuestion(
    questionOrOwner: Extract<ElicitationRound, { kind: "question" }> | string | undefined,
    legacyQuestion?: Extract<ElicitationRound, { kind: "question" }>,
  ) {
    const question = legacyQuestion ?? (typeof questionOrOwner === "object" ? questionOrOwner : undefined);
    if (question?.kind !== "question" || !question.continuation?.gmail)
      throw new Error("Gmail did not provide a complete approval request.");
    const owner = this.workspaceDelivery.owner();
    if (!owner || this.env.USER_PLANNER.idFromName(owner).toString() !== this.ctx.id.toString())
      throw new Error("Main could not identify the conversation for this Gmail approval.");
    if (!question.continuation.gmail ||
        this.ctx.storage.kv.get("gmail-agent-history-generation") !== question.continuation.gmail.generation)
      throw new Error("The connected Gmail account changed before approval could be requested.");
    const item = await this.commitTaskWrite(() => this.inbox.elicitationQuestion(question, owner));
    console.info({ event: "gmail_mcp_approval", stage: "presented", tool: question.continuation.tool });
    return item;
  }
  private googleGuide() {
    const env = this.env as unknown as ConnectorEnv;
    const owner = this.ctx.id.toString();
    return connectionGuide(connectorOrigin(env), (kind) => kind === "gmail-agent"
      ? env.GOOGLE_CONNECTION.getByName(gmailAgentConnectionName(owner)).gmailAgentStatus()
      : env.GOOGLE_CONNECTION.getByName(kind + "/" + owner).status(kind));
  }
  async startConnectionGuide(
    workflow: string,
    args: { kind?: ConnectionGuideKind },
    conversation?: string,
  ) {
    const id = await stableInboxKey([workflow, conversation, args]);
    const replay = this.inbox.published("mcp-" + id + "-1");
    if (replay) return replay;
    let result;
    try {
      result = await runElicitingTool(this.googleGuide(), { workflow: id, tool: guideTool, args });
    } catch (error) {
      if (error instanceof UnsupportedElicitation) throw new PlannerError(409, error.message);
      throw error;
    }
    if (result.kind === "complete") return { status: "complete" as const, text: result.text };
    return this.commitTaskWrite(() => this.inbox.elicitationQuestion(result, conversation));
  }
  proposeConnector(input: Parameters<AgentInbox["external"]>[0]) {
    return this.inbox.external(input);
  }
  settleEmailAction(
    id: string,
    outcome: import("./connectors/email-outbound.ts").OutboundEmailSettlement,
  ) {
    return this.commitTaskWrite(() => this.inbox.settleEmailAction(id, outcome));
  }
  private readonly emailRoutines = new EmailRoutines(this.reminders, this.ctx.storage.kv);
  private readonly mailAttention = new MailAttention(
    this.ctx.storage,
    this.inbox,
    this.workspace,
    this.reminders,
    () => this.workspaceDelivery.owner(),
    this.commitTaskWrite,
    this.emailRoutines,
    this.emailLedger,
    (id) => this.calendars.status(id),
    (typeId, kind) => this.plugins.enabledTypes(kind).some(({ definition }) => definition.id === typeId),
    async () => {
      const binding = (this.env as unknown as ConnectorEnv).GOOGLE_CONNECTION;
      if (!binding) return null;
      try {
        const ctx = await binding.getByName("gmail/" + this.ctx.id.toString()).reviewContext("gmail");
        if (!ctx) return null;
        return {
          account: ctx.account,
          generation: ctx.generation,
          mailComposeAuthorized: Boolean(ctx.mailComposeAuthorized),
          mailCapabilities: ctx.mailCapabilities ?? { draft: false, send: false },
        };
      } catch {
        return null;
      }
    },
  );
  private async syncGmailMutedSenders(mutedSenders: string[]) {
    const binding = (this.env as unknown as ConnectorEnv).GOOGLE_CONNECTION;
    if (!binding) return;
    try {
      await binding.getByName("gmail/" + this.ctx.id.toString()).syncMutedSenders(mutedSenders);
    } catch {
      /* Gmail connector may not be configured in isolated tests */
    }
  }

  async setMailConsent(since: number | null, provider = "gmail") {
    if (this.routineSources.get(provider)?.kind !== "email.received") throw new PlannerError(400,"Unknown email source.");
    await this.commitTaskWrite(() => this.mailAttention.consent(since,provider));
    if (since !== null && provider === "gmail") {
      const muted = this.memory.emailPlaybook().mutedSenders;
      if (muted.length) await this.syncGmailMutedSenders(muted);
    }
  }
  setGmailAgentGrant(generation: string | null) {
    if (generation) this.ctx.storage.kv.put("gmail-agent-history-generation", generation);
    else this.ctx.storage.kv.delete("gmail-agent-history-generation");
  }
  readHandlingMemory(event: AgentEventKind) {
    return this.memory.handling(event);
  }

  updateHandlingMemory(event: AgentEventKind, change: HandlingChange, source: MemorySource) {
    if (source.chat !== "me" || source.mode !== "explicit") throw new PlannerError(403, "Use Main to change standing instructions.");
    return this.memory.updateHandling(event, change, source);
  }

  readEmailPlaybook() {
    return this.memory.emailPlaybook(this.emailLedger.suggestedMutes());
  }

  upsertEmailPlaybookRule(
    input: import("./interfaces/agent-memory.ts").EmailPlaybookRuleInput,
    source: MemorySource,
  ) {
    if (source.chat !== "me" || source.mode !== "explicit")
      throw new PlannerError(403, "Use Main to change email playbook rules.");
    return this.memory.upsertEmailRule(input, source);
  }

  deleteEmailPlaybookRule(id: string, expectedRevision: number | undefined, source: MemorySource) {
    if (source.chat !== "me" || source.mode !== "explicit")
      throw new PlannerError(403, "Use Main to delete email playbook rules.");
    return this.memory.deleteEmailRule(id, expectedRevision);
  }

  async muteEmailSenderMemory(sender: string, source: MemorySource) {
    if (source.chat !== "me" || source.mode !== "explicit")
      throw new PlannerError(403, "Use Main to mute email senders.");
    const result = this.memory.muteSender(sender, source);
    this.emailLedger.dismissMuteSuggestion(result.sender);
    await this.syncGmailMutedSenders(result.mutedSenders);
    return result;
  }

  recallAgentPreferences(topic?: MemoryTopic, query?: string) {
    return this.memory.recall(topic, query);
  }
  saveAgentPreference(input: PreferenceInput, source: MemorySource) {
    this.workspace.requireChat(source.chat, true);
    return this.memory.add(input, source);
  }
  forgetAgentPreferences(ids: string[]) {
    const removed = ids.filter((id) => this.memory.remove(id).removed).length;
    return { status: "forgotten" as const, removed };
  }
  protected createRoutineSources(): Map<string,RoutineSource> {
    return new Map<string,RoutineSource>([
    ["gmail", gmailRoutineSource({
      connection: () => (this.env as unknown as ConnectorEnv).GOOGLE_CONNECTION.getByName("gmail/" + this.ctx.id.toString()),
      planner:this.ctx.id.toString(), ai:this.env.AI, consent:() => this.mailAttention.epoch("gmail"),
      context:(thread,at,email) => ({
        ...this.mailContext(thread,at,email),
        pipeline: this.emailPipelineDeps(thread,at,email),
      }),
      publish:(mail,active) => this.mailAttention.receive(mail,active),
    })],
    ]);
  }
  private readonly routineSources = this.createRoutineSources();

  incomingAnalysisRetry(source: string) { return this.routineRuns.retryStatus(source); }

  async acceptRoutineEvent(input: RoutineInput) {
    const adapter = this.routineSources.get(input.source);
    if (!adapter || adapter.kind !== input.kind) throw new PlannerError(400, "Unknown routine input source.");
    const id = taskUuid(await stableInboxKey(["input",input.kind,input.source,input.key]));
    return this.commitTaskWrite(() => {
      if (!adapter.authorized(input.epoch)) return;
      const owner = this.workspaceDelivery.owner();
      if (!owner) throw new PlannerError(409,"Waiting for the planner owner to start a run.");
      const now = Date.now(), zone = this.reminders.settings().timeZone;
      this.routineRuns.enqueue({id,owner,anchor:now,due:now,expires:now + 24 * 3_600_000,zone,
        event:{kind:input.kind, source:input.source, data:input.reference, epoch:input.epoch},
        handling:this.memory.instructionsFor(input.kind),day:new Intl.DateTimeFormat("en-CA",{timeZone:zone}).format(now)});
    });
  }

  emailPipelineDeps(
    thread: string,
    receivedAt = Date.now(),
    email?: IncomingEmail,
    provider = "gmail",
  ): EmailPipelineDependencies {
    const queryText = email ? [email.subject, email.snippet].filter(Boolean).join(" ") : "";
    const candidates = this.emailLedger.searchCandidateTasks(queryText, receivedAt, thread, provider, 10);
    const seenPlugins = new Set<string>();
    const plugins = [...this.plugins.enabledTypes("task"), ...this.plugins.enabledTypes("event")].flatMap(
      ({ definition }) => {
        if (seenPlugins.has(definition.id)) return [];
        seenPlugins.add(definition.id);
        return [{ typeId: definition.id, label: definition.label, definition }];
      },
    );
    const emailMem = this.memory.emailContext();
    return {
      classifier: this.classifier,
      extractor: this.extractor,
      timeZone: this.reminders.settings().timeZone,
      plugins,
      candidates,
      playbookRules: emailMem.playbookRules,
      mutedSenders: emailMem.mutedSenders,
      memoryPrefs: {
        communication: emailMem.communicationPrefs,
        schedule: emailMem.schedulePrefs,
        work: emailMem.workPrefs,
      },
      onPlaybookHits: (ruleIds) => this.memory.recordEmailRuleHits(ruleIds),
      openSlots: () =>
        findOpenMeetingSlots(
          this.ctx.storage.sql,
          receivedAt,
          this.reminders.settings().timeZone,
          emailMem.schedulePrefs,
        ),
      findDuplicateCalendar: (input) => this.emailLedger.findDuplicateCalendarEvent(input),
      findConflicts: (schedule, excludeTaskId) =>
        this.emailLedger.findConflictingEvents(schedule, excludeTaskId),
    };
  }

  mailContext(thread: string, receivedAt = Date.now(), email?: IncomingEmail, provider = "gmail") {
    const queryText = email ? [email.subject, email.snippet].filter(Boolean).join(" ") : "";
    const candidates = this.emailLedger.searchCandidateTasks(queryText, receivedAt, thread, provider, 10);
    return {
      ...this.mailAttention.context(thread, provider),
      candidates,
      rules: provider === "gmail" ? this.emailRoutines.gmailRules(receivedAt) : [],
    };
  }
  async finishMailRoutine(runId: string, input: unknown) {
    const mail = this.emailRoutines.live(runId);
    if (!mail) return "This Gmail routine is no longer active.";
    const result = parseSchema(gmailRoutineResult, input);
    const task = mail.action === "propose-task";
    await this.mailAttention.receive({
      id:runId, thread:mail.thread, since:mail.since, receivedAt:mail.receivedAt, source:mail.source,
      decision:{mode:"now", summary:result.title, evidence:mail.quote, needsBody:false,
        actions:task ? [{title:result.title, due:result.due, prior:null, withdraw:false}] : []},
    }, () => !!this.emailRoutines.live(runId), result.body, () => {
      this.routineRuns.markPublished(runId);
      if (mail.action === "notify-fixed")
        this.workspace.addEvent({id:"gmail-fixed/" + runId, chat:"me", kind:"trigger",
          title:"Gmail routine delivered a fixed notification", body:mail.ruleTitle ?? mail.subject});
    });
    return task ? "Task proposal published for review." : "Notification published.";
  }

  receiveMail(mail: MailArrival) {
    return this.mailAttention.receive(mail);
  }
  async proposeMailTask(input: { id: string; title: string; body: string; source: string }) {
    const digest = await stableInboxKey(["mail", input.id]);
    const taskId = taskUuid(digest);
    return this.inbox.request(
      "mail-" + digest,
      {
        operation: "createTask",
        method: "POST",
        url: "https://planner.internal/api/tasks",
        args: { requestBody: { id: taskId, title: input.title } },
      },
      {},
      { title: input.title, body: input.body, source: input.source },
    );
  }

  private async agentFetch(request: Request) {
    const chat = request.headers.get("x-2do-agent-chat");
    const origin = request.headers.get("x-2do-agent-origin");
    const context: AgentContext = {
      calendar: chatCalendar.safeParse({
        date: request.headers.get("x-2do-agent-date"),
        timeZone: request.headers.get("x-2do-agent-zone"),
      }).data,
      conversation: chat ? decodeURIComponent(chat) : undefined,
      replaces: request.headers.get("x-2do-agent-replaces") ?? undefined,
      submission: request.headers.get("x-2do-agent-submission") ?? undefined,
      origin: origin === "chat" || origin === "scheduled" ? origin : undefined,
    };
    // Provider and timer callbacks later address this planner by its opaque ID.
    // Only persist an authenticated name that actually derives this object's ID.
    if (context.conversation) {
      const owner=plannerOwner(context.conversation);
      if (this.env.USER_PLANNER.idFromName(owner).toString() !== this.ctx.id.toString())
        return Response.json({error:"Conversation belongs to another planner."},{status:403});
      if (this.workspaceDelivery.owner() !== owner || !this.ctx.storage.kv.get("workspace:seeded"))
        await this.commitTaskWrite(() => this.workspaceDelivery.remember(owner));
    }
    const chatId = publicChat(context.conversation);
    const comment = context.conversation?.startsWith("side:") ? this.workspace.comments.anchor(chatId) : undefined;
    if (comment && context.origin === "chat") context.replaces ??= this.workspace.comments.pendingRevision(chatId);
    const mcp = plannerMcpHandler(
      async (req, operation, args) => {
        if (
          (context.conversation?.startsWith("routine:") || context.origin === "scheduled") &&
          (context.origin !== "scheduled" ||
            !this.reminders.authorizesRoutine(context.conversation, context.submission))
        )
          return Response.json(
            { error: "This scheduled routine is no longer active." },
            { status: 403 },
          );
        if (operation === "setReminder" && (args.requestBody as {trigger?:{kind?:string}})?.trigger?.kind === "gmail" &&
            this.reminders.rule(String(args.id))?.trigger.kind !== "gmail")
          return Response.json({error:"Configure incoming email in Main with readHandlingInstructions and updateHandlingInstructions."}, {status:409});
        try {
          if (comment) this.workspace.comments.checkOperation(chatId,comment,operation,args,context.replaces);
          if (
            req.method === "GET" ||
            [
              "readCalendarRange",
              "proposeSchedule",
              "searchTasks",
              "readTaskSummaries",
              "linkWorkspaceItem",
              "askUser",
              "notifyUser",
              "proposeTime",
              "proposeChanges",
              "requestCommentRevision",
            ].includes(operation)
          ) {
            const resp = await this.routes.fetch(req, { fromAgent: true, ...context });
            if (operation === "proposeTime" && context.conversation && resp.ok) {
              const proposal = await resp.clone().json<{ id: string }>();
              return Response.json({ ...proposal, inboxItemId: proposal.id });
            }
            return resp;
          }
          if (!operationEffect(operation))
            return Response.json(
              { error: "This capability has no registered change policy." },
              { status: 403 },
            );
          const digest = await stableInboxKey([
            context.conversation,
            context.submission ?? crypto.randomUUID(),
            operation,
            args,
          ]);
          const id = "change-" + digest;
          if (
            operation === "updateTask" &&
            (args.requestBody as { schedule?: unknown })?.schedule !== undefined &&
            this.db.task(String(args.id))?.schedule?.type === "fixed"
          )
            return Response.json(
              { error: "Use proposeTime for a fixed event. Its schedule requires user review." },
              { status: 409 },
            );
          const captureDate = operation === "createTask" ? this.prepareTaskCreate(args, digest, context) : undefined;
          const target = typeof args.id === "string" ? this.db.task(args.id)?.title : undefined;
          const name = target ?? (args.requestBody as { title?: string } | undefined)?.title;
          const description = name
            ? {
                title:
                  operation.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()) +
                  " · " +
                  name,
                body: "Requested planner changes",
              }
            : undefined;
          return Response.json(
            await this.inbox.request(
              id,
              { operation, args, url: req.url, method: req.method, captureDate },
              context,
              description,
            ),
          );
        } catch (error) {
          if (error instanceof PlannerError || error instanceof HTTPException)
            return Response.json({ error: error.message }, { status: error.status });
          throw error;
        }
      },
      (name) => !connectorAgentToolNames.has(name) && (!comment || commentTools.includes(name)),
      comment ? commentReferenceTool(() => this.workspace.scopeForTurn(chatId, context.submission), ({ kind, id, after }) => {
        if (kind === "task") return this.plugins.details(id);
        if (kind === "goal") return this.goals.get(id);
        const zone = context.calendar?.timeZone ?? "UTC";
        const notebook = new Notebook(this.store, this.planner, this.commitTaskWrite, this.plugins, this.goals);
        return { date: id, notebook: notebook.readDay(id), ...this.db.search({
          date: id, interval: planningDayInterval(id, zone), after, limit: 24,
        }) };
      }) : context.conversation && !context.conversation.startsWith("routine:") && context.origin !== "scheduled"
        ? dayPlanningContext(this.db, this.memory) : undefined,
      comment ? {taskId:comment.kind === "task" ? comment.taskId : undefined, conversation:context.conversation, submission:context.submission} : undefined,
      request.headers.get("x-2do-agent-acknowledgement") === "1" ? () => acknowledgementToolError : undefined,
    );
    return mcp.fetch(request);
  }

  protected createExtractor(): TitleExtractor | undefined {
    if(!this.env.AI)return;
    const classifier=ClefClassifier.using(this.env.AI);
    return Object.assign(clairicExtractor(this.env.AI),{planningIntents:classifier.planningIntents.bind(classifier)});
  }

  protected createClassifier(): CoreClassifier | undefined {
    return this.env.AI ? ClefClassifier.using(this.env.AI) : undefined;
  }

  protected createEffects(): ReadonlyMap<string, EffectHandler> {
    return new Map(
      this.env.AI ? [["nutrition.estimate", mealEstimator(this.env.AI, this.images)]] : [],
    );
  }
  private static readonly alarmBackoffKey = "alarm:backoff";
  private alarmBackoff() {
    return (
      this.ctx.storage.kv.get<Record<string, { attempts: number; until: number }>>(
        UserPlanner.alarmBackoffKey,
      ) ?? {}
    );
  }
  private alarmSubsystems(): {
    name: string;
    due: () => number | null | undefined;
    run: () => Promise<void>;
  }[] {
    return [
      {
        name: "mailAttention",
        due: () => this.mailAttention.nextDue(),
        run: () => this.commitTaskWrite(() => this.mailAttention.deliver()),
      },
      {
        name: "chatTitles",
        due: () => this.chatTitles.nextDue(),
        run: () =>
          this.chatTitles.process(this.commitTaskWrite, (opening) =>
            generateChatTitle(this.env.AI, opening),
          ),
      },
      {
        name: "workspaceDelivery",
        due: () => this.workspaceDelivery.nextDue(),
        run: () => this.workspaceDelivery.process(),
      },
      {
        name: "reminders",
        due: () => this.reminders.nextDue(),
        run: () => this.reminders.processDue(this.commitTaskWrite),
      },
      {
        name: "inbox",
        due: () => this.inbox.nextDue(),
        run: () => this.inbox.processDue(this.commitTaskWrite),
      },
      {
        name: "recurrences",
        due: () => this.recurrences.nextDue(),
        run: () => this.commitTaskWrite(() => this.recurrences.extend()),
      },
      {
        name: "carryover",
        due: () => this.carryover.nextDue(),
        run: () => this.commitTaskWrite(() => this.carryover.processDue()),
      },
      ...(this.classification
        ? [
            {
              name: "classification",
              due: () => this.pluginDb.nextDue(),
              run: () => this.classification!.processDue(this.commitTaskWrite),
            },
          ]
        : []),
      {
        name: "workflows",
        due: () => this.plugins.workflows.db.nextDue(),
        run: () => this.plugins.workflows.processDue(this.commitTaskWrite),
      },
      ...(this.extraction
        ? [
            {
              name: "extraction",
              due: () => this.extraction!.queue.nextDue(),
              run: () => this.extraction!.processDue(this.commitTaskWrite),
            },
          ]
        : []),
    ];
  }
  private nextDue() {
    const backoff = this.alarmBackoff();
    const due = this.alarmSubsystems()
      .map(({ name, due }) => {
        const raw = due();
        if (raw == null) return null;
        const entry = backoff[name];
        return entry ? Math.max(raw, entry.until) : raw;
      })
      .filter((time): time is number => time != null);
    return due.length ? Math.min(...due) : null;
  }

  private classificationBatchSize() {
    const size = Number(this.env.TASK_CLASSIFICATION_BATCH_SIZE);
    return Number.isInteger(size) && size >= 1 && size <= 64 ? size : 8;
  }

  private pruneRetention(now = Date.now(), limit = 100) {
    const pruneAt = this.ctx.storage.kv.get<number>("planner:prune-at") ?? 0;
    if (now < pruneAt) return;
    this.calendarReceipts.prune(now, limit);
    const cutoff = `gmail-turn-at:${String(Math.max(0, Math.floor(now - 30 * 86_400_000))).padStart(15, "0")}:`;
    for (const [key, marker] of this.ctx.storage.kv.list<string>({
      prefix: "gmail-turn-at:",
      end: cutoff,
      limit,
    })) {
      this.ctx.storage.kv.delete("gmail-turn/" + marker);
      this.ctx.storage.kv.delete(key);
    }
    this.ctx.storage.kv.put("planner:prune-at", now + 3_600_000);
  }

  async alarm() {
    const now = Date.now();
    this.pruneRetention(now);
    const backoff = this.alarmBackoff();
    const hadBackoff = Object.keys(backoff).length > 0;
    const subsystems = this.alarmSubsystems();
    const active = subsystems.filter(({ name, due }) => {
      const raw = due();
      if (raw == null) return false;
      const effective = backoff[name] ? Math.max(raw, backoff[name].until) : raw;
      return effective <= now;
    });
    const results = await Promise.allSettled(active.map((subsystem) => subsystem.run()));
    const nextBackoff = { ...backoff };
    for (const [index, result] of results.entries()) {
      const { name } = active[index];
      if (result.status === "fulfilled") {
        delete nextBackoff[name];
      } else {
        const attempts = (backoff[name]?.attempts ?? 0) + 1;
        const delay = Math.min(3_600_000, 2_000 * 2 ** Math.min(attempts - 1, 11));
        nextBackoff[name] = { attempts, until: Date.now() + delay };
        console.error(
          JSON.stringify({
            event: "planner_alarm_subsystem_failed",
            subsystem: name,
            attempts,
            error: result.reason instanceof Error ? result.reason.message : String(result.reason),
          }),
        );
      }
    }
    for (const { name, due } of subsystems) {
      if (nextBackoff[name] && due() == null) delete nextBackoff[name];
    }
    await this.ctx.storage.transaction(async (txn) => {
      if (Object.keys(nextBackoff).length)
        this.ctx.storage.kv.put(UserPlanner.alarmBackoffKey, nextBackoff);
      else if (hadBackoff) this.ctx.storage.kv.delete(UserPlanner.alarmBackoffKey);
      await this.scheduleNextAlarm(txn, await txn.getAlarm());
    });
  }

  async admitWorkspaceTurn(owner:string,chat:string,input:WorkspaceInput,scope:string[]=[],claim?:string) {
    try{
      if(this.env.USER_PLANNER.idFromName(owner).toString()!==this.ctx.id.toString()) return Response.json({error:"Planner changed."},{status:403});
      const marker=taskUuid(await stableInboxKey([input.idempotencyKey]));
      const admitted = await this.commitTaskWrite(()=>{
        this.workspaceDelivery.remember(owner);
        const message = input.message;
        const user = typeof message !== "string" && message.kind === "user";
        this.workspace.requireChat(chat, user);
        if (!user) return input;
        const previous=this.ctx.storage.sql.exec("SELECT 1 FROM agent_turn_scope WHERE chat=? AND turn=?",chat,marker).toArray().length;
        const model = this.workspace.grant(chat, marker, scope);
        const grantKey="gmail-turn/"+marker;
        const generation=chat==="me" ? this.ctx.storage.kv.get<string>(previous ? grantKey : "gmail-agent-history-generation") : undefined;
        if (!previous && generation) {
          this.ctx.storage.kv.put(grantKey, generation);
          this.ctx.storage.kv.put(
            `gmail-turn-at:${String(Math.max(0, Date.now())).padStart(15, "0")}:${marker}`,
            marker,
          );
        }
        // Keep the original wire format for legacy turns and freeze the choice across retries.
        const header = generation ? `${marker} ${model} gmail=${generation}` : model === defaultChatModel ? marker : `${marker} ${model}`;
        return { ...input, message: { ...message, body: `[2do turn ${header}]\n${message.body}` } };
      });
      const receipt=typeof input.message!=="string" && input.message.kind==="user" ? await this.workspaceDelivery.admitUser(owner,chat,admitted) : await this.workspaceDelivery.admit(owner,chat,admitted);
      if(claim){
        const hash=await stableInboxKey([claim]);
        this.workspace.sql.exec("INSERT OR IGNORE INTO agent_device_origin(chat,submission,claim) VALUES(?,?,?)",chat,receipt.submissionId,hash);
      }
      return Response.json(receipt,{status:202});
    }catch(error){
      const status=(error as {status?:number}).status;
      if(status && status>=400 && status<500)return Response.json({error:(error as Error).message},{status});
      throw error;
    }
  }
  async recordedDevicePreview(chat:string,submission:string,call:string){
    const id="device-"+taskUuid(await stableInboxKey([chat,submission,call]));
    return this.inbox.published(id)?.source==="device";
  }
  async receiveDevicePreview(owner:string,chat:string,input:workspaceZod.infer<typeof import('./agents/device-receipt.ts').deviceReceipt>){
    const stored=this.workspace.sql.exec<{claim:string}>("SELECT claim FROM agent_device_origin WHERE chat=? AND submission=?",chat,input.submissionId).toArray()[0];
    if(stored && (!input.claim || !constantTimeEqual(await stableInboxKey([input.claim]), stored.claim)))return Response.json({error:"This action belongs to the original tab."},{status:403});
    if(!stored && ["preview","authorize"].includes(input.status))return Response.json({error:"This device did not register this submission."},{status:409});
    const id="device-"+taskUuid(await stableInboxKey([chat,input.submissionId,input.toolCallId]));
    try{
      const itemId=await this.commitTaskWrite(()=>{
        const item=this.inbox.devicePreview(id,chat==="me"?owner:sideConversation(owner,chat),input);
        if(!item && ["applied","unavailable","rejected"].includes(input.status)){
          this.workspace.addEvent({id:"device/"+id,chat,kind:"device",title:input.label,body:input.status});
        }
        return item;
      });
      return Response.json({accepted:true,itemId},{status:202});
    }catch(error){if(error instanceof PlannerError)return Response.json({error:error.message},{status:error.status});throw error;}
  }
  async publishChatMilestone(owner:string,chat:string,data:workspaceZod.infer<typeof reportMilestone>) {
    if(this.env.USER_PLANNER.idFromName(owner).toString()!==this.ctx.id.toString())throw new PlannerError(403,"Planner changed.");
    return this.commitTaskWrite(()=>{this.workspaceDelivery.remember(owner); return this.workspace.milestone(chat,data);});
  }
  hasSideChat(id: string) {
    return !!this.store
      .select({ id: sideChats.id })
      .from(sideChats)
      .where(eq(sideChats.id, id))
      .get();
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    this.sharedDays.message(ws, message);
  }
  webSocketClose(ws: WebSocket, code: number, reason: string) {
    this.sharedDays.disconnect(ws);
    ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
  }
  webSocketError(ws: WebSocket) {
    this.sharedDays.disconnect(ws);
    ws.close(1011, "Connection lost");
  }

  async fetch(request: Request) {
    const path = new URL(request.url).pathname;
    const shared = /^\/api\/shared-days\/(?:me|[a-f0-9]{64})\/(\d{4}-\d{2}-\d{2})\/([a-z]+)$/.exec(path);
    if (shared) {
      const viewer = request.headers.get("X-2do-Room-Viewer");
      if (!viewer || !/^[a-f0-9]{64}$/.test(viewer)) return new Response(null, { status: 403 });
      return serveSharedPage(
        request, viewer, this.ctx.id.toString(), shared[1], shared[2], this.sharedDays,
        () => new Notebook(this.store, this.planner, this.commitTaskWrite, this.plugins, this.goals, this.extractor, this.classification),
        id => this.routes.fetch(new Request(new URL("/api/images/" + encodeURIComponent(id), request.url))),
      );
    }
    if (path === "/mcp") return this.agentFetch(request);
    const scope = this.ctx.id.toString();
    const expected = request.headers.get(plannerScopeHeader);
    if (expected !== null && expected !== scope) {
      return Response.json(
        { error: "This request belongs to a different planner. Reload to verify your account." },
        {
          status: 412,
          headers: { "Cache-Control": "no-store" },
        },
      );
    }
    const owner = request.headers.get("x-2do-agent-owner");
    if(owner && this.env.USER_PLANNER.idFromName(decodeURIComponent(owner)).toString()===scope && !this.ctx.storage.kv.get("workspace:seeded")){
      await this.commitTaskWrite(()=>this.workspaceDelivery.remember(decodeURIComponent(owner)));
    }
    const result = await this.routes.fetch(request, {
      viewerConversation: owner ? decodeURIComponent(owner) : undefined,
    });
    const response = new Response(result.body, result);
    response.headers.set(plannerScopeHeader, scope);
    return response;
  }
}
