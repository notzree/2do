import { CornerUpRight } from "lucide-react";
import type { Task } from "@2do/api/plan";
import { carryoverShadowDetails } from "./calendar.ts";

export function CarryoverShadow({ task, day }: { task: Task; day: string }) {
  const { label, destination } = carryoverShadowDetails(task, day);
  return (
    <div className="carryover-shadow">
      <span>{label}</span>
      <span className="carryover-pill">
        <CornerUpRight size={12} aria-hidden="true" />Moved to {destination}
      </span>
    </div>
  );
}
