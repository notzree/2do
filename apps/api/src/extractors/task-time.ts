import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";
import type { ExtractionField, TitleExtractor, PlanningIntent } from "./clairic.ts";

import { tagKey, taskTag } from "../interfaces/plan.ts";
import { firstHabitDay } from "../interfaces/habits.ts";
import type { TaskTiming } from "../interfaces/core-type.ts";
export type { TaskTiming } from "../interfaces/core-type.ts";

export type TimingContext = {
  timeZone: string;
  referenceDate?: string;
  defaultDate?: string;
  durationMinutes?: number | null;
  deadline?: boolean;
  decisions?: { intents: PlanningIntent[]; tags: string[]; route: { timing: boolean; outline: boolean } };
};

const date = z.iso.date();
const time = z.iso.time();
const duration = z.int().positive().max(525600);
const standardOffsets = new Map([
  ["EST", "-05:00"],
  ["EDT", "-04:00"],
  ["CST", "-06:00"],
  ["CDT", "-05:00"],
  ["MST", "-07:00"],
  ["MDT", "-06:00"],
  ["PST", "-08:00"],
  ["PDT", "-07:00"],
]);

function timingFields(deadline: boolean): ExtractionField[] {
  const relative =
    "Use the calendar reference to resolve relative days in the title. Read only the title for intent.";
  const due = deadline
    ? "The title was entered as a deadline. Treat an otherwise unqualified date or time as its due date or time."
    : "A deadline must be stated or clearly conveyed as a due time, distinct from planned work.";
  const fields: ExtractionField[] = [
    {
      path: "scheduled_date",
      kind: "date",
      instructions:
        "Date when the planned work occurs. Return null for a title with no day or a date that is only a deadline. " +
        relative +
        " " +
        due,
    },
    {
      path: "scheduled_date_phrase",
      kind: "text",
      instructions:
        "Copy the exact calendar date expression for when the work happens, such as 'tomorrow', 'Thursday', or 'Dec 4'. Return null if the title contains only a clock time, a duration, or a date that is only a deadline. " +
        due,
    },
    {
      path: "start_time",
      kind: "time",
      instructions:
        "Ignore times requested only for reminders. Starting clock time of a scheduled appointment or work block, read only from the title. E.g. at 7 am -> 07:00:00. No deadline time, no ambiguous or alternative times. " +
        due,
    },
    {
      path: "end_time",
      kind: "time",
      instructions:
        "Ending clock time of a scheduled work block or appointment. In '2–3pm', the end is 15:00:00. Ignore any deadlines. Use only a stated clock time, not a computed end from a duration. " +
        due,
    },
    {
      path: "end_time_phrase",
      kind: "text",
      instructions:
        "Copy the exact ending clock time of the scheduled work interval from the task title, such as '3pm' in '2–3pm'. Return null if only a duration or a deadline is given.",
    },
    {
      path: "scheduled_time_zone",
      kind: "text",
      instructions:
        "Copy the time zone or UTC offset written next to the scheduled clock time, for example 'PST', 'UTC', '+02:00', or 'America/Toronto'. Return null if the title does not state one for the schedule.",
    },
    {
      path: "ambiguous_schedule",
      kind: "boolean",
      instructions:
        "Does the title give alternative scheduled times without choosing one, or give a start hour whose AM/PM is unclear? For example, return true for '7pm or 9pm' or 'at 7'. A definite range such as '2–3pm' is not ambiguous.",
    },
    {
      path: "due_date",
      kind: "date",
      instructions:
        "The calendar date by which the task is due. Return null if no deadline date is stated. " +
        relative +
        " " +
        due,
    },
    {
      path: "deadline_phrase",
      kind: "text",
      instructions:
        "Copy the clause in the task title that says when it must be finished, for example 'due Friday' or 'by the end of the month'. Return null for ordinary scheduled times, including 'at 7am' or 'meet Friday'. Include the wording that makes it a deadline.",
    },
    {
      path: "due_time",
      kind: "time",
      instructions:
        "Local time after the due date, in HH:mm:ss. Ignore times before the deadline phrase. " +
        due,
    },
    {
      path: "due_time_phrase",
      kind: "text",
      instructions:
        "Exact clock-time phrase belonging to a deadline in the task title. Copy just the phrase including AM or PM, for example '5pm'. No phrase for end of day without a clock time. " +
        due,
    },
    {
      path: "due_time_zone",
      kind: "text",
      instructions:
        "Copy the time zone or UTC offset explicitly attached to the due time, such as 'PST', 'UTC', or '+02:00'. Ignore the time zone of any separate work block.",
    },
    {
      path: "duration_seconds",
      kind: "duration",
      instructions:
        "Only explicitly stated amount of time spent doing the task, in seconds. Null when absent. Distances including meters abbreviated m are not elapsed time.",
    },
  ];
  return fields.map((field) => ({ ...field, modelKey: field.path }));
}

function planningFields(intents: PlanningIntent[]) {
  const fields: ExtractionField[] = [
    {
      path: "tags_explicit", kind: "text-list",
      instructions: "Extract labels the user explicitly assigns as tags. Copy only the exact label words, without the # prefix. Never infer categories, include ticket numbers or use calendar reference text.",
    },
    {
      path: "dependency_titles",
      kind: "text-list",
      instructions:
        "Exact titles of previously named tasks or events this work must wait for, copied from the input. Exclude dates, general timing, subtasks and vague descriptions.",
    },
    {
      path: "repeat_phrase",
      kind: "text",
      instructions:
        "Exact phrase explicitly requesting repetition, e.g. every other Tuesday. Null for one-time dates.",
    },
    {
      path: "repeat_day_group",
      kind: "text",
      instructions:
        "Copy ONLY the exact weekday, workday, business day or weekend term if the repeat is restricted to that group. Include the plural when present. Null for daily, every day, weekly or individually named days.",
    },
    {
      path: "repeat_weekday_names",
      kind: "text-list",
      instructions:
        "Copy only the weekday names explicitly listed in the recurrence, e.g. Monday and Thursday. Null if none.",
    },
    {
      path: "repeat_days",
      kind: "number",
      instructions:
        "For explicit daily or weekly recurrence, number of calendar days per repetition. Every Tuesday = 7, every other week = 14. Null for monthly or yearly.",
    },
    {
      path: "repeat_months",
      kind: "number",
      instructions:
        "Month interval for explicit monthly or annual recurrence. Yearly = 12. Otherwise null.",
    },
    {
      path: "repeat_after_completion",
      kind: "text",
      instructions:
        "Copy the exact words making the next occurrence relative to completing the previous one, e.g. 'after I finish' or 'after completion'. Null for calendar repeats like daily or every Monday.",
    },
    {
      path: "repeat_until",
      kind: "date",
      instructions: "Inclusive last day of an explicitly bounded repeat. Otherwise null.",
    },
    {
      path: "alert_phrase",
      kind: "text",
      instructions: "Exact words requesting a reminder. Null for just a due date.",
    },
    {
      path: "alert_minutes",
      kind: "number",
      instructions:
        "Minutes before the start or deadline that the user explicitly wants an alert. At start is 0. Null for a reminder without an offset.",
    },
    {
      path: "alert_clock_phrase",
      kind: "text",
      instructions:
        "Copy the exact clock time requested for sending the notification, including AM/PM. No phrase for relative offsets such as 15 minutes before, and no meeting time.",
    },
    {
      path: "alert_time",
      kind: "time",
      instructions:
        "Unambiguous local clock time for an explicitly timed reminder. Null for offsets and ambiguous times.",
    },
    {
      path: "alert_date_phrase",
      kind: "text",
      instructions:
        "Copy the words giving the date for the alert, such as tomorrow. Null when absent.",
    },
    {
      path: "alert_date",
      kind: "date",
      instructions:
        "Date explicitly requested for the reminder, resolved against the calendar reference. Ignore a separate due date or appointment.",
    },
    {
      path: "alert_is_work_time",
      kind: "boolean",
      instructions:
        "Is the reminder clock explicitly also the task or meeting start? False if the time describes only the alert.",
    },
    {
      path: "alert_time_zone",
      kind: "text",
      instructions: "Time zone specifically stated for the reminder, null if absent.",
    },
    {
      path: "alert_at_deadline",
      kind: "boolean",
      instructions: "True if requested alert is relative to a deadline rather than the start.",
    },
    {
      path: "backlog_phrase",
      kind: "text",
      instructions:
        "Exact words requesting unscheduled backlog or someday placement, null otherwise.",
    },
    {
      path: "meeting_location",
      kind: "text",
      instructions:
        "Exact meeting location stated in the input, excluding times and URLs. Otherwise null.",
    },
    {
      path: "meeting_link",
      kind: "text",
      instructions: "Exact HTTPS video meeting join URL present in the title. Otherwise null.",
    },
  ];
  return fields
    .filter((f) => intents.some((intent) => f.path.startsWith(intent + "_")))
    .map((f) => ({ ...f, modelKey: f.path, optionalAnswer: true }));
}
async function planningValues(
  extract: TitleExtractor,
  title: string,
  state: string,
  reference: string,
  signal: AbortSignal,
  decided?: PlanningIntent[],
) {
  const intents = decided ?? await extract.planningIntents?.(title, signal);
  if (!intents) return {};
  const fields = planningFields(intents);
  const values = fields.length ? await extract(state, fields, signal, reference) : {};
  return {
    ...values,
    has_deadline: intents.includes("deadline"),
    ...(intents.includes("study") && { study: true }),
  };
}
function calendarReference(reference: Temporal.PlainDate) {
  const days = Array.from({ length: 7 }, (_, offset) => {
    const day = reference.add({ days: offset });
    const weekday = day.toLocaleString("en-US", { weekday: "long" });
    if (offset === 0) return weekday + " " + day.toString() + " is today";
    if (offset === 1) return "tomorrow is " + weekday + " " + day.toString();
    return weekday + " is " + day.toString();
  });
  return (
    "Calendar reference: " +
    days.join("; ") +
    ". This month's last day is " +
    reference.with({ day: reference.daysInMonth }).toString() +
    "."
  );
}

function valid<T>(schema: z.ZodType<T>, value: unknown) {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function titlePhrase(title: string, value: unknown) {
  return typeof value === "string" && value.trim() && title.includes(value) ? value : undefined;
}

function timeZoneFor(title: string, value: unknown, fallback: string) {
  const zone = titlePhrase(title, value)?.trim();
  return zone ? (standardOffsets.get(zone.toUpperCase()) ?? zone) : fallback;
}

function localInstant(day: string, clock: string, timeZone: string) {
  return Temporal.PlainDate.from(day)
    .toPlainDateTime(clock)
    .toZonedDateTime(timeZone, { disambiguation: "reject" })
    .toInstant();
}

async function groundedClock(extract: TitleExtractor, phrase: string, signal: AbortSignal) {
  try {
    const result = await extract(
      phrase,
      [
        {
          path: "clock_time",
          modelKey: "clock_time",
          kind: "time",
          instructions:
            "Convert this unambiguous clock time to 24-hour HH:mm:ss. Return null if AM/PM is ambiguous.",
        },
      ],
      signal,
    );
    return valid(time, result.clock_time);
  } catch {
    return undefined;
  }
}
/** Clairic interprets the title. Only typed values reach the calendar conversion. */
export async function extractTaskTime(
  extract: TitleExtractor | undefined,
  title: string,
  context: TimingContext,
  subtypeFields?: { fields: ExtractionField[]; receive(values: Awaited<ReturnType<TitleExtractor>>): void; signal: AbortSignal },
): Promise<TaskTiming> {
  if (!extract) return {};
  const reference = context.referenceDate
    ? Temporal.PlainDate.from(context.referenceDate)
    : Temporal.Now.plainDateISO(context.timeZone);
  const fallbackDay = context.defaultDate ?? reference.toString();
  const timeout = AbortSignal.timeout(15_000);
  const signal = subtypeFields ? AbortSignal.any([timeout, subtypeFields.signal]) : timeout;
  let values: Awaited<ReturnType<TitleExtractor>>;
  try {
    const state = "Task title: " + title + "\n\n" + calendarReference(reference);
    const groundedSubtypes = (subtypeFields?.fields ?? []).map((f) => ({ ...f, ground: title }));
    const fields = context.decisions?.route.timing === false && !context.deadline
      ? groundedSubtypes : [...timingFields(!!context.deadline), ...groundedSubtypes];
    const [timing, planning] = await Promise.allSettled([
      fields.length ? extract(state, fields, signal, reference.toString()) : {},
      planningValues(extract, title, state, reference.toString(), signal, context.decisions?.intents),
    ]);
    if (subtypeFields) {
      if (timing.status === "rejected") throw timing.reason;
      if (planning.status === "rejected") throw planning.reason;
      subtypeFields.receive(timing.value);
    }
    values = {
      ...(timing.status === "fulfilled" && timing.value),
      ...(planning.status === "fulfilled" && planning.value),
    };
  } catch (error) {
    if (subtypeFields) throw error;
    console.warn(JSON.stringify({ event: "task_time_extraction_unavailable" }));
    return {};
  }

  const result: TaskTiming = {};
  const labels = new Map<string, string>();
  if (Array.isArray(values.tags_explicit)) {
    for (const value of values.tags_explicit) {
      const label = taskTag.safeParse(value.trim().replace(/^#/, ""));
      if (label.success && title.includes(label.data)) labels.set(tagKey(label.data), label.data);
    }
  }
  if (labels.size) result.tags = [...labels.values()].slice(0, 12);
  else if (context.decisions?.tags.length) {
    result.tags = context.decisions.tags;
    result.inferredTags = true;
  }
  if (Array.isArray(values.dependency_titles))
    result.prerequisiteTitles = values.dependency_titles
      .filter((t) => typeof t === "string" && title.includes(t))
      .slice(0, 8);
  if (values.study === true) result.study = true;
  if (titlePhrase(title, values.backlog_phrase)) result.backlog = true;
  if (titlePhrase(title, values.repeat_phrase)) {
    const months = valid(z.int().positive().max(366), values.repeat_months);
    const days = valid(z.int().positive().max(366), values.repeat_days);
    const names = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
    const group = titlePhrase(title, values.repeat_day_group)?.trim().toLowerCase();
    const weekdays =
      group && ["weekday","weekdays","workday","workdays","business day","business days"].includes(group)
        ? [1, 2, 3, 4, 5]
        : group === "weekend" || group === "weekends" ? [6, 7]
        : Array.isArray(values.repeat_weekday_names)
          ? [
              ...new Set(
                values.repeat_weekday_names
                  .map((v) => {
                    const norm = v.trim().toLowerCase().replace(/\.$/, "").replace(/s$/, "");
                    return (
                      names.findIndex(
                        (n) => n === norm || (norm.length >= 3 && n.startsWith(norm)),
                      ) + 1
                    );
                  })
                  .filter(Boolean),
              ),
            ]
          : [];
    if (months || days || weekdays.length) {
      const frequency = months
        ? months % 12 === 0
          ? "yearly"
          : "monthly"
        : days! % 7 === 0
          ? "weekly"
          : "daily";
      result.recurrence = {
        frequency: weekdays.length ? "weekly" : frequency,
        ...(weekdays.length && { weekdays }),
        interval: weekdays.length
          ? Math.max(1, Math.round((days ?? 7) / 7))
          : months
            ? frequency === "yearly"
              ? months / 12
              : months
            : frequency === "weekly"
              ? days! / 7
              : days!,
        timeZone: context.timeZone,
        ...(!weekdays.length && titlePhrase(title, values.repeat_after_completion) && { afterCompletion: true }),
        ...(valid(date, values.repeat_until) && { until: String(values.repeat_until) }),
      };
    }
  }
  const datePhrase = titlePhrase(title, values.scheduled_date_phrase);
  const extractedDay = datePhrase ? valid(date, values.scheduled_date) : undefined;
  // A weekday inside the cadence is not a separate first-date instruction.
  // On Thursday, “every Tuesday and Thursday” starts today even if the model
  // resolved Tuesday first. A separate start clause still supplies the anchor.
  const partOfRule = datePhrase && (titlePhrase(title, values.repeat_phrase)?.includes(datePhrase) ||
    Array.isArray(values.repeat_weekday_names) && values.repeat_weekday_names.includes(datePhrase));
  const firstRepeat = result.recurrence?.weekdays?.length
    ? firstHabitDay(partOfRule ? fallbackDay : extractedDay ?? fallbackDay, result.recurrence)
    : undefined;
  const lead = valid(z.int().min(0).max(43200), values.alert_minutes);
  if (titlePhrase(title, values.alert_phrase) && lead !== undefined)
    result.reminder = {
      anchor: values.alert_at_deadline === true ? "due" : "start",
      minutes: lead,
    };
  const alertPhrase = titlePhrase(title, values.alert_clock_phrase);
  const alertTime =
    alertPhrase &&
    (valid(time, values.alert_time) ??
      (values.due_time_phrase === alertPhrase ? valid(time, values.due_time) : undefined) ??
      (await groundedClock(extract, alertPhrase, signal)));
  if (titlePhrase(title, values.alert_phrase) && alertTime) {
    try {
      const at = localInstant(
        firstRepeat && !titlePhrase(title, values.alert_date_phrase)
          ? firstRepeat : valid(date, values.alert_date) ?? fallbackDay,
        alertTime,
        timeZoneFor(title, values.alert_time_zone, context.timeZone),
      );
      result.reminder = { anchor: "at", at: at.toString({ smallestUnit: "millisecond" }) };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  const rawLocation = titlePhrase(title, values.meeting_location)?.trim();
  const location = rawLocation ? rawLocation.slice(0, 400) : undefined;
  const joinUrl = valid(z.url({ protocol: /^https$/ }).max(2048), titlePhrase(title, values.meeting_link));
  if (location || joinUrl)
    result.meeting = { ...(location && { location }), ...(joinUrl && { joinUrl }) };
  const minutes =
    typeof values.duration_seconds === "number"
      ? valid(duration, values.duration_seconds / 60)
      : undefined;
  if (minutes !== undefined) result.durationMinutes = minutes;

  const hasScheduledDate = !!datePhrase;
  const scheduledDate = hasScheduledDate || values.start_time ? firstRepeat ?? extractedDay : undefined;
  const startTime = valid(time, values.start_time);
  const endTime = titlePhrase(title, values.end_time_phrase) && valid(time, values.end_time);
  if (startTime && values.ambiguous_schedule !== true && (!hasScheduledDate || scheduledDate || result.recurrence)) {
    try {
      const day = scheduledDate ?? fallbackDay;
      const timeZone = timeZoneFor(title, values.scheduled_time_zone, context.timeZone);
      const start = localInstant(day, startTime, timeZone);
      let end = start.add({ minutes: context.durationMinutes ?? minutes ?? 60 });
      if (endTime) {
        const overnight = Temporal.PlainTime.compare(endTime, startTime) < 0;
        const endDay = overnight ? Temporal.PlainDate.from(day).add({ days: 1 }).toString() : day;
        end = localInstant(endDay, endTime, timeZone);
      }
      if (Temporal.Instant.compare(start, end) < 0) {
        result.schedule = {
          type: "fixed",
          start: start.toString({ smallestUnit: "millisecond" }),
          end: end.toString({ smallestUnit: "millisecond" }),
        };
        if (endTime && minutes === undefined) {
          const elapsed = valid(duration, start.until(end).total("minutes"));
          if (elapsed !== undefined) result.durationMinutes = elapsed;
        }
      }
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  } else if (scheduledDate && values.start_time === undefined && !endTime) {
    result.schedule = { type: "day", date: scheduledDate };
  }

  if (
    result.reminder?.anchor === "at" &&
    result.schedule?.type === "fixed" &&
    Date.parse(result.schedule.start) === Date.parse(result.reminder.at) &&
    !values.alert_is_work_time
  )
    delete result.schedule;
  if (
    result.reminder?.anchor === "at" &&
    result.schedule?.type === "day" &&
    values.alert_date_phrase === values.scheduled_date_phrase &&
    values.alert_is_work_time === false
  )
    delete result.schedule;
  if (
    !context.deadline &&
    (!titlePhrase(title, values.deadline_phrase) ||
      (values.has_deadline === false && (result.recurrence || result.schedule)))
  )
    return result;

  const dueDate = valid(date, values.due_date);
  const duePhrase = titlePhrase(title, values.due_time_phrase);
  let dueTime = duePhrase && valid(time, values.due_time);
  if (duePhrase && !dueTime) dueTime = await groundedClock(extract, duePhrase, signal);
  if (dueTime) {
    try {
      const timeZone = timeZoneFor(title, values.due_time_zone, context.timeZone);
      const at = localInstant(dueDate ?? fallbackDay, dueTime, timeZone);
      result.due = { type: "time", at: at.toString({ smallestUnit: "millisecond" }), timeZone };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  } else if (dueDate) {
    result.due = { type: "day", date: dueDate };
  }
  if (context.deadline && result.due && result.schedule) {
    // An unqualified deadline can also be returned by the work fields. Keep one projection.
    const duplicate =
      result.schedule.type === "day"
        ? result.schedule.date === (dueDate ?? fallbackDay)
        : result.schedule.type === "fixed" &&
          result.due.type === "time" &&
          result.schedule.start === result.due.at;
    if (duplicate) delete result.schedule;
  }
  return result;
}
