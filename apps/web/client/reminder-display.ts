import type { Task } from "@2do/api/plan";
import { api } from "./query.ts";
export function describeReminder(r: NonNullable<Task["reminder"]>) {
  return r.anchor === "at"
    ? new Date(r.at).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : r.minutes
      ? r.minutes + " min before " + r.anchor
      : "At " + r.anchor;
}
export const notificationQuery = {
  queryKey: ["planner", "reminders"],
  queryFn: async () => (await api.GET("/api/reminders")).data!,
};
