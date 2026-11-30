---- MODULE WakeEligibility ----
EXTENDS Naturals, FiniteSets
\* One pending reminder or mail item, no unrelated planner work, warm object. Clock ranges from 0 to 2.
VARIABLES source, due, alarm, owner, completed, returned
vars == <<source, due, alarm, owner, completed, returned>>

Init ==
    /\ source = "none"
    /\ due = 0
    /\ alarm = 0
    /\ owner = FALSE
    /\ completed = FALSE
    /\ returned = FALSE

TypeOK ==
    /\ source \in {"none", "workout", "mail", "early"}
    /\ due \in 0..2
    /\ alarm \in 0..2
    /\ owner \in BOOLEAN
    /\ completed \in BOOLEAN
    /\ returned \in BOOLEAN

\* Import completed a matched task; relative reminder has no pending due time.
MatchedWorkout ==
    /\ source="none"
    /\ source' = ("workout")
    /\ completed' = (TRUE)
    /\ UNCHANGED <<due, alarm, owner, returned>>

\* clearWearableWorkouts uses db.transaction; tracking.remove reopens task and taskChanged rebuilds reminder_slot but does not reconcile the planner alarm.
DisconnectWorkout ==
    /\ source="workout" /\ completed
    /\ completed' = (FALSE)
    /\ due' = (2)
    /\ returned' = (TRUE)
    /\ UNCHANGED <<source, alarm, owner>>

\* MailAttention.receive commits notification with a due time; nextDue returns null without routing owner.
OwnerlessMail ==
    /\ source="none"
    /\ source' = ("mail")
    /\ due' = (1)
    /\ UNCHANGED <<alarm, owner, completed, returned>>

\* agentFetch writes routing owner using kv.put without commitTaskWrite; use a read-only MCP call.
McpLearnsOwner ==
    /\ source="mail" /\ ~owner
    /\ owner' = (TRUE)
    /\ returned' = (TRUE)
    /\ UNCHANGED <<source, due, alarm, completed>>

\* Regular scheduled mutation stores future reminder plus its alarm.
FutureReminder ==
    /\ source="none"
    /\ source' = ("early")
    /\ due' = (2)
    /\ alarm' = (2)
    /\ UNCHANGED <<owner, completed, returned>>

\* An earlier platform alarm fires. With only future reminders/inbox work, no sub-handler commits or re-arms.
EarlyWake ==
    /\ source="early" /\ ~returned
    /\ alarm' = (0)
    /\ returned' = (TRUE)
    /\ UNCHANGED <<source, due, owner, completed>>

Next == MatchedWorkout \/ DisconnectWorkout \/ OwnerlessMail \/ McpLearnsOwner \/ FutureReminder \/ EarlyWake
Spec == Init /\ [][Next]_vars

WorkoutRearms == (source="workout" /\ returned) => alarm=due
OwnerRearms == (source="mail" /\ owner) => alarm#0
EarlyWakeRearms == (source="early" /\ returned) => alarm=due
====
