import type { TaskDetails } from "../interfaces/task-plugins.ts";
import { googleExercise } from "./exercise-catalog.ts";

type Recording = NonNullable<TaskDetails["wearable"]>;

export function usesRecording(recording: Recording | undefined, manualStatus?: string) {
  return recording && (recording.metricSource !== "manual" || manualStatus === "Planned" || manualStatus === "Completed");
}

export function recordedActivity(recording: Recording) {
  const exercise = recording.exercise ?? googleExercise(recording.activity);
  const minutes = Number(recording.minutes.toFixed(1));
  const elapsed = Number(recording.elapsedMinutes.toFixed(1));
  const distance = recording.km === null ? null : Number(recording.km.toFixed(2)) + " km";
  return {
    summary: [minutes + (elapsed === minutes ? " min" : " active min"), distance]
      .filter(Boolean)
      .join(" · "),
    properties(timeZone: string) {
      return [
        { label: "Exercise", value: exercise.label },
        { label: "Kind", value: exercise.kind },
        {
          label: "Started",
          value: new Intl.DateTimeFormat(undefined, {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone,
          }).format(new Date(recording.start)),
        },
        { label: elapsed === minutes ? "Duration" : "Active time", value: minutes + " min" },
        ...(elapsed !== minutes ? [{ label: "Elapsed time", value: elapsed + " min" }] : []),
        { label: "Distance", value: distance ?? "Unavailable" },
        { label: "Source", value: "Fitbit" },
      ];
    },
  };
}
