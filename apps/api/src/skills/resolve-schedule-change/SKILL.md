---
name: resolve-schedule-change
description: Use when creating or moving an appointment, meeting, time block, all-day event, or standalone deadline in the planner or linked calendar.
---

Identify the date and start time from the request and conversation. Ask through askUser if a timed commitment is missing a start or if a missing duration affects the choice. An explicitly all-day commitment uses a day schedule. If the user delegates choosing a slot, read that day's commitments with readDayPlanningContext.

Use kind event for calendar commitments. A standalone cutoff uses due with no time block. Attach productivity.deadline when available and link deliverables with deadlineEventId if requested.

Read an existing event and its revision before making a change. Preserve its duration unless the user asks otherwise. Use proposeTime with both start and end for a fixed event. Check its calendar link before describing provider effects and direct the user to the source for an imported event. Report the actual dates and receipt status.
