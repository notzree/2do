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

\* clearWearableWorkouts now uses commitTaskWrite. A reopened task re-arms its reminder.
DisconnectWorkout ==
    /\ source="workout" /\ completed
    /\ completed' = (FALSE)
    /\ due' = (2)
    /\ alarm' = (2)
    /\ returned' = (TRUE)
    /\ UNCHANGED <<source, owner>>

\* MailAttention.receive commits notification with a due time; nextDue returns null without routing owner.
OwnerlessMail ==
    /\ source="none"
    /\ source' = ("mail")
    /\ due' = (1)
    /\ UNCHANGED <<alarm, owner, completed, returned>>

\* agentFetch now invokes commitTaskWrite when remembering an unseeded routing owner.
McpLearnsOwner ==
    /\ source="mail" /\ ~owner
    /\ owner' = (TRUE)
    /\ alarm' = due
    /\ returned' = (TRUE)
    /\ UNCHANGED <<source, due, completed>>

\* Regular scheduled mutation stores future reminder plus its alarm.
FutureReminder ==
    /\ source="none"
    /\ source' = ("early")
    /\ due' = (2)
    /\ alarm' = (2)
    /\ UNCHANGED <<owner, completed, returned>>

\* An earlier platform alarm fires. The successful alarm handler now reconciles the next deadline.
EarlyWake ==
    /\ source="early" /\ ~returned
    /\ alarm' = due
    /\ returned' = (TRUE)
    /\ UNCHANGED <<source, due, owner, completed>>

Next == MatchedWorkout \/ DisconnectWorkout \/ OwnerlessMail \/ McpLearnsOwner \/ FutureReminder \/ EarlyWake
Spec == Init /\ [][Next]_vars

WorkoutRearms == (source="workout" /\ returned) => alarm=due
OwnerRearms == (source="mail" /\ owner) => alarm#0
EarlyWakeRearms == (source="early" /\ returned) => alarm=due
====
