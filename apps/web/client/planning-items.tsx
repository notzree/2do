import { Button } from "./ui/button.tsx";
import { Clock3, Inbox, MapPin, Repeat2 } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import type { Task, Plan } from "@2do/api/plan";
import { api, queryClient } from "./query.ts";
import { dayKey } from "./calendar.ts";
import { FindTime } from "./find-time.tsx";
import { InspectorSection } from "./inspector-section.tsx";
import type { Mutate } from "./use-plan.ts";
import type { FormEvent } from "react";
type ItemProps = { task: Task; mutate: Mutate; day: string; busy?: boolean };
type Rule = NonNullable<Task["recurrence"]>;
type SeriesChange = {
  recurrence?: Rule;
  title?: string;
  stop?: true;
  schedule?: NonNullable<Task["schedule"]>;
};
function submitForm(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return new FormData(event.currentTarget);
}
const stringField = (data: FormData, key: string) => String(data.get(key) ?? "").trim();
function seriesFields(form: FormData, task: Task, rule: Rule | undefined): SeriesChange {
  const action = stringField(form, "action");
  if (action === "stop") return { stop: true };
  if (action === "rename") return { title: stringField(form, "title") };
  if (action === "move") {
    const start = Date.parse(stringField(form, "start"));
    const duration =
      task.schedule?.type === "fixed"
        ? Date.parse(task.schedule.end) - Date.parse(task.schedule.start)
        : (task.durationMinutes ?? 60) * 60000;
    return {
      schedule: {
        type: "fixed",
        start: new Date(start).toISOString(),
        end: new Date(start + duration).toISOString(),
      },
    };
  }
  const frequency = stringField(form, "frequency") as Rule["frequency"];
  const weekdays = form.getAll("weekday").map(Number);
  const until = stringField(form, "until");
  return {
    recurrence: {
      frequency,
      ...(frequency === "weekly" && weekdays.length && { weekdays }),
      interval: Number(form.get("interval")),
      timeZone: rule?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      afterCompletion: form.has("afterCompletion"),
      ...(until && { until }),
    },
  };
}
function RepeatEditor({
  task,
  rule,
  revision,
  day,
  mutate,
  busy,
}: { rule?: Rule | null; revision: number } & ItemProps) {
  const save = useMutation({
    mutationFn: async ({ change, scope }: { change: SeriesChange; scope: "following" | "all" }) => {
      if (rule)
        await api.POST("/api/planning/series/{id}", {
          params: { path: { id: task.id } },
          body: { ...change, scope, revision },
        });
      else
        await api.PATCH("/api/tasks/{id}", {
          params: { path: { id: task.id } },
          body: {
            revision: task.revision,
            recurrence: change.recurrence,
            ...(!task.schedule && !task.due && { schedule: { type: "day", date: day } }),
          },
        });
      await queryClient.invalidateQueries({ queryKey: ["planner"] });
    },
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    const form = submitForm(e);
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    if (submitter instanceof HTMLButtonElement) form.set("action", submitter.value);
    if (
      stringField(form, "action") === "move" &&
      !Number.isFinite(Date.parse(stringField(form, "start")))
    ) {
      const input = e.currentTarget.elements.namedItem("start") as HTMLInputElement | null;
      input?.focus();
      return;
    }
    const change = seriesFields(form, task, rule ?? undefined);
    if (
      change.title === "" ||
      (change.stop &&
        !window.confirm("Stop this repeat and remove its remaining unedited occurrences?"))
    )
      return;
    save.mutate({ change, scope: stringField(form, "scope") === "all" ? "all" : "following" });
  }
  return (
    <InspectorSection title={rule ? "Repeats " + rule.frequency : "Repeat"} icon={Repeat2}>
      <form onSubmit={submit} key={JSON.stringify(rule)}>
        <div className="planning-form">
          <label>
            Every
            <input
              type="number"
              aria-label="Repeat interval"
              name="interval"
              defaultValue={rule?.interval ?? 1}
              min="1"
              max="366"
              required
            />
          </label>
          <label>
            Frequency
            <select name="frequency" defaultValue={rule?.frequency ?? "weekly"}>
              {(["daily", "weekly", "monthly", "yearly"] as const).map((v, i) => (
                <option key={v} value={v}>
                  {["days", "weeks", "months", "years"][i]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <details>
          <summary>Specific weekdays</summary>
          <div className="planning-form">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label, i) => (
              <label key={label}>
                <span>
                  <input
                    type="checkbox"
                    name="weekday"
                    value={i + 1}
                    defaultChecked={rule?.weekdays?.includes(i + 1)}
                  />
                  {label}
                </span>
              </label>
            ))}
          </div>
        </details>
        {task.kind === "task" && (
          <label>
            <span>
              <input
                type="checkbox"
                name="afterCompletion"
                defaultChecked={rule?.afterCompletion}
              />{" "}
              Repeat after completion
            </span>
          </label>
        )}
        <label>
          Ends (optional)
          <input type="date" name="until" defaultValue={rule?.until} />
        </label>
        {rule && (
          <label>
            Apply to
            <select name="scope" defaultValue="following">
              <option value="following">This and following</option>
              <option value="all">Entire series</option>
            </select>
          </label>
        )}
        <button type="submit" value="save" disabled={save.isPending}>
          Save repeat
        </button>
        {rule && (
          <details>
            <summary>Series actions</summary>
            <label>
              Series title
              <input name="title" defaultValue={task.title} maxLength={240} />
            </label>
            <button type="submit" value="rename">
              Rename series
            </button>
            <label>
              New start
              <input type="datetime-local" name="start" />
            </label>
            <button type="submit" value="move">
              Move series
            </button>
            <button
              type="button"
              disabled={busy || task.status === "cancelled"}
              onClick={() => {
                if (task.kind === "task") {
                  void mutate.updateTask(task.id, { revision: task.revision, status: "cancelled" });
                } else if (window.confirm("Skip this occurrence?")) {
                  void mutate.deleteTask(task.id);
                }
              }}
            >
              {task.kind === "task" ? "Cancel this occurrence" : "Skip this occurrence"}
            </button>
            <button type="submit" value="stop">
              Stop repeating
            </button>
          </details>
        )}
      </form>
      {save.error && <p role="alert">{save.error.message}</p>}
    </InspectorSection>
  );
}
function MeetingDetails({ task, mutate, busy }: Pick<ItemProps, "task" | "mutate" | "busy">) {
  const meeting = task.meeting;
  function save(e: FormEvent<HTMLFormElement>) {
    const data = submitForm(e);
    if (busy) return;
    void mutate.updateTask(task.id, {
      revision: task.revision,
      meeting: {
        ...meeting,
        location: stringField(data, "location"),
        joinUrl: stringField(data, "join") || undefined,
      },
    });
  }
  return (
    <InspectorSection title="Meeting details" icon={MapPin}>
      {meeting?.joinUrl && (
        <a href={meeting.joinUrl} target="_blank" rel="noreferrer">
          Join meeting
        </a>
      )}
      {meeting?.sourceUrl ? (
        <>
          <p>{meeting.location}</p>
          <a href={meeting.sourceUrl} target="_blank" rel="noreferrer">
            Open in Google Calendar
          </a>
        </>
      ) : (
        <form onSubmit={save} key={JSON.stringify(meeting)}>
          <label>
            Location
            <input name="location" defaultValue={meeting?.location} />
          </label>
          <label>
            Join link
            <input name="join" type="url" pattern="https://.*" defaultValue={meeting?.joinUrl} />
          </label>
          <button type="submit" disabled={busy}>Save details</button>
        </form>
      )}
    </InspectorSection>
  );
}
function WorkSessions({ task, mutate, day, busy }: ItemProps) {
  const sessions = task.workSessions ?? [];
  const change = (workSessions: typeof sessions) => {
    if (busy) return;
    return mutate.updateTask(task.id, { revision: task.revision, workSessions });
  };
  function add(e: FormEvent<HTMLFormElement>) {
    const form = submitForm(e),
      start = Date.parse(stringField(form, "start"));
    if (busy) return;
    void change([
      ...sessions,
      {
        type: "fixed",
        start: new Date(start).toISOString(),
        end: new Date(start + Number(form.get("minutes")) * 60000).toISOString(),
        pinned: true,
      },
    ]);
  }
  return (
    <InspectorSection title="Work sessions" count={sessions.length} icon={Clock3}>
      {sessions.map((s, i) => (
        <div key={s.start}>
          {new Date(s.start).toLocaleString()} · {(Date.parse(s.end) - Date.parse(s.start)) / 60000}{" "}
          min
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void change(sessions.map((b, j) => (j === i ? { ...b, pinned: !b.pinned } : b)))
            }
          >
            {s.pinned ? "Unpin" : "Pin"}
          </button>
          <button type="button" disabled={busy} onClick={() => void change(sessions.filter((_, j) => i !== j))}>
            Remove
          </button>
        </div>
      ))}
      <form onSubmit={add}>
        <label>
          Start
          <input type="datetime-local" name="start" defaultValue={day + "T09:00"} required />
        </label>
        <label>
          Minutes
          <input
            type="number"
            name="minutes"
            min="1"
            max="1440"
            defaultValue={task.durationMinutes ?? 30}
            required
          />
        </label>
        <button type="submit" disabled={busy}>Add work session</button>
      </form>
    </InspectorSection>
  );
}
export function ItemPlanning({ task, plan, mutate, day, busy }: ItemProps & { plan: Plan }) {
  const rule = (task.seriesId ? plan.tasks.find((t) => t.id === task.seriesId) : task)?.recurrence;
  return (
    <div className="item-planning">
      <div className="planning-actions">
        {task.kind === "task" && task.status === "planned" && (
          <FindTime
            date={[task.currentDay ?? day, dayKey(new Date())].sort()[1]}
            taskIds={[task.id]}
          />
        )}
        {task.kind === "task" && task.status !== "cancelled" &&
          (task.schedule || task.currentDay || !!task.workSessions?.length) &&
          !rule && (
            <Button size="xs" title="Move to backlog" aria-label="Move to backlog"
              disabled={busy}
              onClick={() => {
                if (busy) return;
                void mutate.updateTask(task.id, {
                  revision: task.revision,
                  schedule: null,
                  workSessions: [],
                });
              }}
            >
              <Inbox /> Backlog
            </Button>
          )}
      </div>
      <RepeatEditor task={task} revision={plan.revision} rule={rule} day={day} mutate={mutate} busy={busy} />
      {task.kind === "event" ? (
        <MeetingDetails task={task} mutate={mutate} busy={busy} />
      ) : (
        <WorkSessions task={task} mutate={mutate} day={day} busy={busy} />
      )}
    </div>
  );
}
