---- MODULE HistoryAlarm ----
EXTENDS Naturals, FiniteSets
\* Only the workspace history queue is active. A warm object stays resident; there are no new foreground writes.
VARIABLES job, alarm, since
vars == <<job, alarm, since>>

Init ==
    /\ job = "idle"
    /\ alarm = FALSE
    /\ since = 0

TypeOK ==
    /\ job \in {"idle", "due", "inFlight", "retry", "complete"}
    /\ alarm \in BOOLEAN
    /\ since \in 0..1

\* WorkspaceDelivery.schedule under UserPlanner.transaction arms the earliest deadline.
Schedule ==
    /\ job = "idle"
    /\ job' = ("due")
    /\ alarm' = (TRUE)
    /\ UNCHANGED <<since>>

\* The delivered alarm is consumed; process claims the history row through a scheduling transaction.
Fire ==
    /\ alarm /\ job \in {"due","retry"}
    /\ job' = ("inFlight")
    /\ alarm' = (FALSE)
    /\ UNCHANGED <<since>>

\* project error and 410 paths now persist the retry through commitTaskWrite; bookkeeping is abstracted at callback return.
ProviderError ==
    /\ job = "inFlight"
    /\ job' = ("retry")
    /\ alarm' = (TRUE)
    /\ UNCHANGED <<since>>

\* Normal page write goes through commitTaskWrite. Single terminal page and no active flights.
ProviderOK ==
    /\ job = "inFlight"
    /\ job' = ("complete")
    /\ UNCHANGED <<alarm, since>>

\* Independent foreground mutation or cold start may re-arm stranded work.
LaterPlannerWrite ==
    /\ job = "retry" /\ ~alarm /\ since=0
    /\ alarm' = (TRUE)
    /\ since' = (1)
    /\ UNCHANGED <<job>>

Next == Schedule \/ Fire \/ ProviderError \/ ProviderOK \/ LaterPlannerWrite
Spec == Init /\ [][Next]_vars

RetryHasWakeup == job = "retry" => alarm
CompletionConsumed == job = "complete" => ~alarm
====
