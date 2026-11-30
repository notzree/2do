---
name: plan-a-goal
description: Turn an aspiration into a measurable planner goal and link the actions that support it. Use when defining or refining a goal, its success criteria, or how to measure it.
---

Keep the user's motivation in their words. Use the outcome, success criterion, and evidence source the user already supplied. If an important choice is missing, call `mcp__planner__askUser` immediately with a focused question and options, then wait for the answer. A question in chat text alone leaves no inbox item. For “I want to get really good at running,” ask what success means and offer choices such as a race time, a distance, or consistent training. Leave the target, units and thresholds to the user.

Stop eliciting once the outcome, success criterion, and evidence source are clear. For a recurring goal, agree on the evaluation period. A target date is optional. “Get my dream physique” could mean a strength result, a measurement, or consistent training. Ask which matters to this person. If they pause before choosing, leave the aspiration in the conversation.

Read listPlannerGoals before creating or amending a record. Check enabled goal subtypes for a rule that measures the agreed outcome. For a numeric target the user will log, createPlannerGoal accepts measurement with unit, comparison, target, and samples. Compare each individual observation with the threshold. “At least 80% on two practice finals” uses atLeast, target 80, unit %, samples 2. “Finish three runs in 25 minutes or less each” uses atMost, target 25, unit minutes, samples 3. Check the direction and count before submitting. For an observable one-time deliverable, a linked task with an explicit satisfies role can capture completion.

For requested practice or preparation, createTask with supportsGoalId, or use editPlannerGoal to link existing tasks as contributes. Keep the exam itself an event. Record an actual score only when supplied, using editPlannerGoal with action record and the observation day. For a linked task use its ID for both entry.id and entry.taskId. For a standalone measurement use a fresh entry ID and null taskId. A correction reuses its entry ID. Review the resulting progress, and distinguish a proposal awaiting approval from a saved change.
