# How priorities work

**Up next** answers one question. Which action makes good use of the next opening while protecting time for commitments and things the user cares about?

The Overview list and Copilot use the same ranking. A read never reschedules work, updates a preference or calls a model. Clef and Clairic can help structure a task at capture. The user can send a **Plan with AI** request when they want to reason through a conflict.

## Decide what can be done

1. Load the planner's open work, active links, incomplete prerequisites and commitments through the end of tomorrow, in the requested time zone. Keep undated work and old open tasks. Exclude previous habit occurrences unless a session is still running.
2. Keep parents with planned children, completed or cancelled work and blocked tasks out of the ready list. A cancelled prerequisite still needs a decision. An event prerequisite clears when it ends. Show up to three blockers separately.
3. Subtract busy events, fixed work and accepted work sessions from the time available before each cutoff. Overlaps cost time once. During a meeting, show the next opening and protect work booked for that time. Future bookings stay out of the list unless an unbooked portion needs attention before the booking starts.
4. Walk backward from each cutoff to its unfinished prerequisites and subtasks. Count shared work once. For example, if two parts of an assignment require the same reading, budget the reading once. Credit reserved minutes. Use the time left after this work as the spare capacity for other actions.
5. Protect scheduled work and the last viable windows for deadlines. An action that would overrun an earlier feasible deadline falls behind work that preserves it. A 90-minute task due in 30 minutes gets a shortfall warning and cannot consume the entire budget for another deadline. When several individually possible tasks cannot all fit at the same cutoff, flag the conflict.

The time calculation is an upper bound on available minutes. It has no way to know unrecorded travel, sleep, breaks, attention or whether a particular task can be split. A missing duration stays unknown. A warning describes a conflict with the current estimates. It is never a guarantee of completion.

## Value within an opening

Within comparable openings, higher scores come first. Time pressure contributes up to 40 points, falling smoothly with spare capacity. Overdue work gets 24. A task assigned to a day gets 8 and a scheduled habit gets another 10. An outstanding goal contributes 12, even for a prerequisite of the linked task. The number of tasks for which this is the last unmet dependency contributes up to 18, with diminishing returns. No tags, goal links or estimates are rewritten. Stable ties use cutoff, title and ID.

A focus chosen in **Tune** adds 100 points within the applicable group until local midnight. A focus never teaches a permanent preference. Learned ratings contribute up to 30 points in either direction. The strongest positive and strongest negative signal count once each. An inferred tag carries half the learned weight and cannot generate a comparison. A maximum of four downstream areas influence any prerequisite.

For a scheduled habit, the system can use the rounded-up median of the last 3–12 distinct confirmed durations from the previous 56 days. The estimate never shortens an explicit duration. If it changes the expected time, the reason includes the sample count. The query uses up to 32 series and respects enabled plugins and corrections to matched workouts. Calendar blocks, missing observations and cancelled occurrences never serve as actual durations.

## Teach the planner with a small choice

The planner asks only about distinct goals or manual tags on closely ranked, actionable alternatives. It avoids prompting during a busy period, a time-critical choice or a temporary focus. One response or skip closes questions for that local date. The same pair has a 14-day cooldown. **Pause** retains learned rankings. **Reset** clears learned ratings without changing focus, tasks, goals or the pause setting.

A comparison uses a small online Bradley–Terry update. For weights L and R, the predicted preference for the left choice is the logistic function of L minus R. The observation is 1 for left, 0 for right, or 0.5 for equal. Add 1.2 times the prediction error to L and subtract the same amount from R. The first decisive answer moves the two weights from zero to +0.6 and −0.6. Ratings stay within ±2 and decay toward neutral with a 60-day half-life. An equal response narrows a pre-existing gap. The numbers are engineering choices. They carry no claim of statistical calibration.

A per-planner record stores at most 64 recent ratings and 16 recent pair keys, along with the focus, pause state and a revision. There is no training on clicks, refusals, inactivity, personal email or completed tasks. No cron is needed. Only a direct feedback request can update the record. It validates the planner-local date, current revision, and the actual areas or offered pair. Old tabs receive a conflict and refresh. The agent has no feedback tool.

## Evidence and boundaries

- [Zhu, Yang and Hsee, The Mere Urgency Effect](https://doi.org/10.1093/jcr/ucy008) found that spurious urgency can draw attention away from higher payoffs. Twodo checks what would actually become infeasible and shows the goal or task a step advances.
- [Gollwitzer and Sheeran, Implementation Intentions and Goal Achievement](https://doi.org/10.1016/S0065-2601(06)38002-1) examined how connecting an action to a concrete situation can support follow-through. The ranker protects work people explicitly placed in time.
- [Buehler, Griffin and Ross, Exploring the Planning Fallacy](https://doi.org/10.1037/0022-3514.67.3.366) studied optimistic completion estimates and relevant past experience. This motivates checking estimates against repeated measurements of the same habit.
- [Lally and colleagues, How are habits formed?](https://doi.org/10.1002/ejsp.674) observed that one missed opportunity had little effect on habit formation in their sample. There is no streak penalty or escalating debt for unlogged days.
- [Guo and Sanner, Real-time Multiattribute Bayesian Preference Elicitation](https://proceedings.mlr.press/v9/guo10b.html) studied choosing useful comparisons while limiting effort. Twodo uses a simpler decision rule based on closeness and relevance to the top action.

These findings motivate the design. The 15-minute margin, score weights, learning rate, cooldown and lookahead are engineering defaults to evaluate with users.

## Repeat the checks

From the repository root, run the policy evaluation with Node 24.

```sh
node --experimental-transform-types apps/api/evals/priority-ranking.mjs
npm test -w @2do/api -- run test/priority-ranking.test.ts test/priority-feedback.test.ts test/priority-store.test.ts test/priority-history.test.ts --maxWorkers=3
```

Pass the path to another checkout's `apps/api/src/core/priorities.ts` as a final argument for a paired comparison. The evaluation varies work size, the competing task's duration and due status, spare time, meetings and dependency structure. In 864 of the 1,200 synthetic schedules, taking the competing task first breaks an otherwise achievable deadline. The baseline at `ca2d3f7` made that choice 504 times. The revised policy made it zero times, including with a conflicting focus set. In 240 cases a preferred alternative fit with the initial spare time above the protection margin. The revised policy chose it in all 240. The remaining 96 cases start inside the margin and allow more than one safe action.

These checks measure specific scheduling invariants. They cannot establish whether a person felt well served or accomplished more. To judge that separately, compare recommendations with held-out explicit choices and track how often questions are skipped alongside deadline misses. Completion rate alone would reward easy work.
