import { createHash } from "node:crypto";
import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";
import type { HabitDatabase } from "../db/habits.ts";
import type { TitleExtractor } from "../extractors/clairic.ts";
import { extractTaskTime } from "../extractors/task-time.ts";
import {
  firstHabitDay,
  type HabitDraft,
  type HabitPreview,
  type HabitPreviewInput,
  type HabitQuery,
  type HabitReport,
} from "../interfaces/habits.ts";
import { createTask, type Task } from "../interfaces/plan.ts";
import { PlannerError, type Planner } from "./planner.ts";
import { scheduleDay } from "./task-days.ts";

function clockInZone(instant: string, timeZone: string) {
  return Temporal.Instant.from(instant)
    .toZonedDateTimeISO(timeZone)
    .toPlainTime()
    .toString({ smallestUnit: "minute" });
}

function localInstant(day: string, clock: string, timeZone: string) {
  try {
    return Temporal.PlainDate.from(day)
      .toPlainDateTime(clock)
      .toZonedDateTime(timeZone, { disambiguation: "reject" })
      .toInstant();
  } catch {
    throw new PlannerError(
      400,
      "Choose a different time. This clock time is missing or ambiguous on the first day in " +
        timeZone +
        ".",
    );
  }
}

function previewReminder(reminder: Task["reminder"], timeZone: string) {
  if (reminder?.anchor === "at") return { clock: clockInZone(reminder.at, timeZone) };
  if (reminder?.anchor === "start") return { minutes: reminder.minutes };
}

/** Preview only. The same extraction fields handle Week, ordinary tasks, and habits. */
export async function previewHabit(
  { text, date, timeZone }: HabitPreviewInput,
  extract?: TitleExtractor,
  signal?: AbortSignal,
): Promise<HabitPreview> {
  const fallback: HabitDraft = {
    title: text,
    start: date,
    recurrence: { frequency: "daily", interval: 1, timeZone },
  };
  if (!extract) return { draft: fallback, source: "offline" };
  let answers: Awaited<ReturnType<TitleExtractor>> = {};
  // The user selected Habits, so inspect repetition even when an abbreviated
  // title doesn't score as a general planning intent. Keep all other intents.
  const provider: TitleExtractor = Object.assign(extract.bind(undefined), {
    async planningIntents(title: string, signal: AbortSignal) {
      const intents = (await extract.planningIntents?.(title, signal)) ?? [];
      return intents.includes("repeat") ? intents : [...intents, "repeat" as const];
    },
  });
  try {
    const timeout = AbortSignal.timeout(8_000);
    const timing = await extractTaskTime(
      provider,
      text,
      { timeZone, referenceDate: date },
      {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        fields: [
          {
            path: "habit_title",
            modelKey: "habit_title",
            kind: "text",
            optionalAnswer: true,
            instructions:
              "Copy the activity from the title, excluding repetition, weekdays, times, reminders and duration. Keep the user's words.",
          },
          {
            path: "habit_start_phrase",
            modelKey: "habit_start_phrase",
            kind: "text",
            optionalAnswer: true,
            instructions:
              "Copy the exact explicit start clause, e.g. 'starting next week'. Null for the repeating weekdays alone.",
          },
          {
            path: "habit_start",
            modelKey: "habit_start",
            kind: "date",
            optionalAnswer: true,
            instructions:
              "First permitted date from an explicit start clause, relative to the calendar reference. Null if no specific start date.",
          },
        ],
        receive: (values) => {
          answers = values;
        },
      },
    );
    const name = answers.habit_title;
    const startPhrase = answers.habit_start_phrase;
    const explicit =
      typeof startPhrase === "string" && startPhrase.trim() && text.includes(startPhrase)
        ? z.iso.date().safeParse(answers.habit_start).data
        : undefined;
    const rule = timing.recurrence;
    const unsupported =
      rule?.afterCompletion ||
      timing.reminder?.anchor === "due" ||
      (timing.durationMinutes ?? 0) > 1440;
    const start =
      explicit ??
      (rule?.weekdays?.length ? date : (scheduleDay(timing.schedule ?? null, timeZone) ?? date));
    const clock =
      timing.schedule?.type === "fixed" ? clockInZone(timing.schedule.start, timeZone) : undefined;
    return {
      source: unsupported ? "unsupported" : rule ? "detected" : "choose",
      draft: {
        title: typeof name === "string" && name.trim() && text.includes(name) ? name.trim() : text,
        rawInput: text,
        recurrence: rule && !rule.afterCompletion ? rule : fallback.recurrence,
        start,
        clock,
        durationMinutes:
          timing.durationMinutes && timing.durationMinutes <= 1440
            ? timing.durationMinutes
            : clock
              ? 60
              : undefined,
        reminder: previewReminder(timing.reminder, timeZone),
        ...(timing.tags?.length && !timing.inferredTags && { tags: timing.tags }),
        ...(timing.study && { study: true }),
      },
    };
  } catch {
    if (signal?.aborted) throw signal.reason;
    return { draft: fallback, source: "offline" };
  }
}

function habitTask(id: string, draft: HabitDraft) {
  const { start, recurrence, clock, durationMinutes, reminder, ...fields } = draft;
  const date = firstHabitDay(start, recurrence);
  if (recurrence.until && date > recurrence.until)
    throw new PlannerError(400, "Choose an end date on or after the first scheduled day.");
  const timeZone = recurrence.timeZone;
  const at = clock ? localInstant(date, clock, timeZone) : undefined;
  const duration = durationMinutes ?? (at ? 60 : null);
  const alert = !reminder
    ? reminder
    : "clock" in reminder
      ? { anchor: "at", at: localInstant(date, reminder.clock, timeZone).toString() }
      : { anchor: "start", minutes: reminder.minutes };
  return createTask.parse({
    id,
    ...fields,
    recurrence,
    timeZone,
    durationMinutes: duration,
    reminder: alert,
    schedule: at
      ? { type: "fixed", start: at.toString(), end: at.add({ minutes: duration! }).toString() }
      : { type: "day", date },
  });
}

export class Habits {
  constructor(
    private readonly db: HabitDatabase,
    private readonly planner: Planner,
  ) {}
  preview = previewHabit;

  create(id: string, draft: HabitDraft) {
    const fingerprint = createHash("sha256").update(JSON.stringify(draft)).digest("hex");
    const prior = this.db.creation(id);
    if (prior) {
      if (prior !== fingerprint)
        throw new PlannerError(409, "This habit was already saved with a different schedule.");
      return this.planner.get(id);
    }
    // The user has reviewed the fields. Classify plugins once for the series
    // root, but never reinterpret an edited schedule or create inferred children.
    const task = this.planner.create(
      habitTask(id, draft),
      draft.rawInput,
      {},
      { extractCore: false },
    );
    this.db.remember(id, fingerprint);
    return task;
  }

  read({ date: through, after, seriesId, detail }: HabitQuery, now = Date.now()): HabitReport {
    const from = Temporal.PlainDate.from(through).subtract({ days: 27 }).toString();
    const { series, occurrences, nextCursor } = this.db.read(from, through, after, seriesId);
    const today = Temporal.Instant.fromEpochMilliseconds(now);
    const habits = series.map(({ id, root, template, firstDay, stoppedOn, nextDay }) => {
      const recurrence = template.recurrence!;
      const { timeZone } = recurrence;
      const localDay = today.toZonedDateTimeISO(timeZone).toPlainDate().toString();
      const entries = occurrences.get(id)!.map((task) => ({
        id: task.id,
        revision: task.revision,
        day: task.occurrenceDay ?? firstDay,
        status: task.status,
        scheduledDay: scheduleDay(task.schedule, timeZone) ?? null,
      }));
      const upcoming = firstDay > through && root.status === "planned" ? firstDay : nextDay;
      return {
        id,
        title: template.title,
        recurrence,
        firstDay,
        stoppedOn,
        clock:
          template.schedule?.type === "fixed"
            ? clockInZone(template.schedule.start, timeZone)
            : undefined,
        durationMinutes: template.durationMinutes,
        tags: root.tags,
        nextDay: stoppedOn ? null : upcoming,
        occurrences: detail === "daily" ? entries : entries.filter((t) => t.day === through),
        completed: entries.filter((t) => t.status === "completed").length,
        skipped: entries.filter((t) => t.status === "cancelled").length,
        unlogged: entries.filter(
          (t) => t.status === "planned" && (t.scheduledDay ?? t.day) < localDay,
        ).length,
      };
    });
    return { from, through, revision: this.planner.revision(), habits, nextCursor };
  }
}
