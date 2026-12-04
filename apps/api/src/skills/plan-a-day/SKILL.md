---
name: plan-a-day
description: Use when choosing what to work on or ordering a day or week around existing commitments, deadlines, and prerequisites.
---

Use readDayPlanningContext for the relevant local day and time zone. Follow its cursor when the answer depends on more results. Use searchTasks for backlog work or a named project beyond the day. Check commitment times, deadlines, durations, and unfinished prerequisites. Offer actionable work before blocked work. Ask for missing availability only when it would change the recommendation.

Fit saved preferences from the planning context around existing commitments. Use recallPreferences if you need to look up a specific preference. Leave uncertain durations as estimates. A plan request ends with a suggested sequence. Make calendar or task changes when the user asks for them.

For calendar lookups beyond the currently materialized period, readCalendarRange prepares the requested occurrences.

Use proposeSchedule for allocating work time. Use the local date and time zone and pass taskIds for a specific selection. The result contains work sessions, pinned blocks, effort shortfalls, and blockers. When the user asks to put the plan on their calendar in Twodo, submit that exact preview to applySchedule. On a revision conflict preview again and show any changed allocation. Calendar imports can prompt a fresh plan via readScheduleChange. Use searchTasks with backlog:true and completed:false for unassigned work; createTask with backlog:true captures for later. Use assignTaskDay to schedule a selection together while preserving existing time blocks. Review a week with readOverview and cite the contributing records and coverage. Read wearable statistics via readRecoveryDays under the existing data grant.
