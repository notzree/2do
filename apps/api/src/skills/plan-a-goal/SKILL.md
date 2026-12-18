---
name: plan-a-goal
description: Define a qualitative or measurable goal and link supporting work.
---

Keep the person's wording. An aspiration can be saved without a metric, deadline or rule. If they ask to define a measurable goal and a necessary choice is missing, call mcp__planner__askUser with choices and wait. Use the stated outcome, measurement and evidence. Never invent targets or thresholds.

Read listPlannerGoals before creating or amending a record. Check enabled goal subtypes for a rule that measures the agreed outcome. For a numeric target the user will log, createPlannerGoal accepts measurement with unit, comparison, target, and samples. Compare each individual observation with the threshold. “At least 80% on two practice finals” uses atLeast, target 80, unit %, samples 2. “Finish three runs in 25 minutes or less each” uses atMost, target 25, unit minutes, samples 3. Check the direction and count before submitting. For an observable one-time deliverable, a linked task with an explicit satisfies role can capture completion.

For requested practice or preparation, createTask with supportsGoalId, or use editPlannerGoal to link existing tasks as contributes. Keep the exam itself an event. Record an actual score only when supplied, using editPlannerGoal with action record and the observation day. For a linked task use its ID for both entry.id and entry.taskId. For a standalone measurement use a fresh entry ID and null taskId. A correction reuses its entry ID. Review the resulting progress, and distinguish a proposal awaiting approval from a saved change.
