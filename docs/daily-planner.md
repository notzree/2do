# How twodo decides what to do next

The planner owns tasks, events, habit occurrences, goals, tags, recorded work, reminders and outstanding reviews. Every model reads a bounded part of that state. A recommendation is a read. A suggestion that needs approval stays in the inbox until the existing review policy accepts it.

## From a sentence to a plan

1. Save the task and its original wording immediately. Inference runs in the existing durable classification queue. Each item has a lease and a revision. A deletion, rename, plugin change or explicit edit can invalidate some or all of a result before it commits.
2. Ask [Clef 2](https://developers.cloudflare.com/workers-ai/models/clef-2/) independent questions about plugin matches, scheduling, checklist structure and the planner’s manual vocabulary. Each input gets its own state. The provider adapter batches up to 64 questions. Only the subtype questions compete for the plugin winner.
3. Ask Clairic for dates, times, list items, explicit tags and plugin fields when needed. Ground text answers in the input, resolve calendar values in the capture zone, and validate the result. A manual tag list, including an empty one, overrides automatic tags. Inference considers up to 20 common manual labels, accepts at most three matches scoring at least 0.82 and marks them as automatic. Clearing or replacing them is an explicit correction.
4. Commit eligible results and refresh affected projections. With no model available, manual entries still work. Habit setup always previews a schedule for review, with a manual fallback. Ordinary recurring notebook tasks follow the existing capture behavior.
5. Overview and Copilot read the same `readPriorities` result. The endpoint uses open work, dates, current commitments, explicit goal links and dependency edges. No inference runs when opening Overview. **Plan with AI** prepares an editable question for Quick chat. Sending it starts a reasoning turn with the user's selected model.

### Example

Suppose “Review SQL plans” is a 20-minute prerequisite for “Submit lab”, tomorrow's deadline. A class starts in 25 minutes. The first task fits the gap. The second appears under **Waiting on**. Completing the review makes submission eligible on the next read. A meeting that has ended can satisfy a time prerequisite. A cancelled task never counts as completed. The endpoint excludes future work blocks, previous unlogged habits, unfinished parents with live children and blocked tasks. It orders remaining work by current time block, deadline pressure, dependency, habit, assigned day and goal support. Shorter work can move up when a meeting limits available time. Up to five options include the reason for their position.

An incoming message is data. Intake still requires the configured connector, consent and category selection. A confident informational update with no unresolved action can become a grounded digest entry. A simple receipt with an extracted amount can propose an expense on its local receipt date. A merchant alone does not warrant a spending task. Scheduling conflicts, linked changes, replies and custom instructions keep their existing reasoning and review path. Pending mail titles open the original review. No mail bodies enter the ranking endpoint.

## Routing objective

The design borrows the per-request comparison from [Baseten’s routing formulation](https://www.baseten.co/blog/introducing-baseten-router/). Choose among eligible routes using the expected value of a correct result, less request cost, wait time and the expected effort of correcting omissions. A missed time or deadline is costlier than a missed checklist split. Consent, revisions, explicit values and approval rules constrain the eligible routes before scoring.

For an optional step, the current policy calls the model when

    estimated likelihood of omission × severity
        ≥ request penalty × extra requests + latency penalty × sequential steps

The likelihood is a decision score. It is a proxy for how much information might be lost by skipping extraction. The weights in `apps/api/src/core/model-router.ts` are initial engineering choices in relative units. They do not represent calibrated probabilities, measured dollars or a proven Pareto optimum. Missing routing scores keep the conservative path. Saving a manual edit requires no decision call. An explicitly selected chat model stays selected.

Run `npm run eval:routing -w @2do/api` with the authenticated cf CLI for a paired synthetic comparison. Set `ROUTER_REPEATS` for repeated runs. Both routes share the decision results and the same criterion for success. One always requests timing and, for tasks, outline extraction. The other gates those calls. Counts include the common decision request per route, and wall times include CLI startup. This checks routing independently of plugin and agent evaluations. Review the per-field misses, especially false deadlines and skipped checklists, before adjusting a threshold. Evaluate later policies on fresh examples and compare them with a cost-matched random policy before claiming general savings.

If Workers AI returns the daily free-allocation error, the planner preserves the original capture, releases its lease and defers further classification until [Cloudflare’s midnight UTC reset](https://developers.cloudflare.com/workers-ai/platform/pricing/). The UI shows the local retry time. It pauses polling for deferred classifications, while other workflows and reminders can still progress. This is separate from temporary provider failures.

The synthetic evaluator also computes the exact chance of covering as many required timing and checklist cases when choosing the same number of gates uniformly at random. These gate counts do not account for the cost of additional requests inside a selected route. Replaying the decision scores is useful for debugging, but does not verify a new model or extraction implementation.

## Evidence and bounds

- **Tags** group tasks and events. Use `#School` at capture or edit the labels on a task page. Week and Month support combinations of tags, linked goals and plugin types. Task search accepts `tag` and a cursor. Stored keys use Unicode NFKC normalization and lowercasing.
- **Area comparisons** use actual Fitness minutes or logged Productivity minutes of the same kind. If an item has both, Fitness takes precedence. Session estimates, calendar allocations and missing observations are excluded. To compare leg days with other gym visits, tag all sessions Gym and the subset Legs. At least two measured sessions on each side are needed. Each task contributes once per group. A cancelled occurrence and an unlogged day are different states.
- **Week** starts with seven days and retains up to three weeks. The indexed window includes relevant notebook references, dependency context, task reminders and carryover history. Text pages use batches of at most seven. The task picker, open backlog, task page and Month may still request the full graph. Historical reports select records for the requested and preceding periods.
- **Reminders** use shared time and quiet-hour calculations. The task picker reads that item's rules and settings. Independent alerts stay independent. Quiet hours can shift delivery.
- **Deployment** applies the additive task tag index and the preceding task-status migration in planner storage. Earlier open tabs receive the old strict shapes on same-origin app requests. Reload to use the new status and tag controls.
