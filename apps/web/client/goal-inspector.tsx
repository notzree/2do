import { useState } from "react";
import { CalendarSearch, CircleCheck, PencilLine, RotateCcw } from "lucide-react";
import type { PlannerGoal } from "@2do/api/goals";
import { useGoalChange } from "./planner-goal-query.ts";
import { captureResumeLabel } from "./task-polling.ts";
import { CheckIns, GoalResults, ReviewProgress } from "./goal-history.tsx";
import { SupportingTasks, type Inspect } from "./goal-tasks.tsx";
import { Button } from "./ui/button.tsx";
import "./planner-goals.css";

export default function GoalInspector({ goal, edit, inspect }: {
  goal: PlannerGoal;
  edit: () => void;
  inspect?: Inspect;
}) {
  const change = useGoalChange(goal);
  const [reviewing, setReviewing] = useState(false);
  const measurable = !!(goal.subtype || goal.measurement || goal.dailyMetric);
  return (
    <div className="goal-detail">
      <div className="goal-actions">
        <Button size="xs" variant="ghost" disabled={change.isPending} onClick={edit}>
          <PencilLine /> Edit goal
        </Button>
        {measurable && (
          <Button size="xs" variant="ghost" aria-expanded={reviewing} onClick={() => setReviewing(!reviewing)}>
            <CalendarSearch /> Review by date
          </Button>
        )}
        {goal.classificationResumeAt && <small>{captureResumeLabel(goal.classificationResumeAt)}</small>}
        {goal.classification === "failed" && <Button size="xs" variant="ghost" disabled={change.isPending}
          onClick={() => change.mutate({ action: "retry-classification" })}>Retry classification</Button>}
        {(goal.manualAchievement || !goal.achieved) && (
          <Button className="goal-achievement" size="xs" disabled={change.isPending}
            onClick={() => change.mutate({ action: "achievement", achieved: !goal.manualAchievement })}>
            {goal.manualAchievement ? <><RotateCcw /> Reopen goal</> : <><CircleCheck /> Mark achieved</>}
          </Button>
        )}
      </div>
      {change.error && (change.variables?.action === "achievement" || change.variables?.action === "retry-classification") &&
        <p role="alert">{change.error.message}</p>}
      {measurable && reviewing && <ReviewProgress goal={goal} />}
      {goal.measurement && <GoalResults goal={goal} change={change} />}
      <div className="goal-panels">
        <SupportingTasks goal={goal} change={change} inspect={inspect} />
        <CheckIns goal={goal} change={change} />
      </div>
    </div>
  );
}
