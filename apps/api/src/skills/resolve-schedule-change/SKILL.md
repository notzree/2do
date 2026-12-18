---
name: resolve-schedule-change
description: Use for appointments, meetings, time blocks, all-day events, deadlines, habits, and other repeating schedules.
---

Identify the date and start time from the request and conversation. Ask through askUser if a timed commitment is missing a start or if a missing duration affects the choice. An explicitly all-day commitment uses a day schedule. If the user delegates choosing a slot, read that day's commitments with readDayPlanningContext.

Habits are scheduled tasks. Use createTask with recurrence and a first schedule matching the chosen weekdays (Monday=1). Use readHabits for the last 28 days, updateTask with status cancelled to skip one occurrence, and editSeries with scope all and stop true to end a habit after today. Unlogged days have unknown outcomes.

Use kind event for calendar commitments. A standalone cutoff uses due with no time block. Attach productivity.deadline when available and link deliverables with deadlineEventId if requested.

For a meeting, use the enabled Productivity meeting subtype (`productivity.meeting`). Its optional `agenda` lists the topics the user wants to discuss. Keep logistics on the event, including its schedule and `meeting.joinUrl`. A request to prepare for a meeting or send a follow-up creates a task.

Read an existing event and its revision before making a change. Preserve its duration unless the user asks otherwise. Use proposeTime with both start and end for a fixed event. Check its calendar link before describing provider effects and direct the user to the source for an imported event. Report the actual dates and receipt status.

For a repeating task or event, set recurrence with its frequency, interval, and local time zone. Use afterCompletion only for tasks explicitly repeated after finishing; until is inclusive. Use editSeries for an entire series or following occurrences, and updateTask for an individual occurrence. Record meeting location and an explicitly supplied HTTPS join link in meeting. Use reminder for a relative start or deadline alert or an absolute at instant. Use setReminder for additional independent alerts. A null reminder mutes inherited item alerts and inheritReminder restores the default. Offer optional details only when they change what the user requested.
