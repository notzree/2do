---- MODULE DisconnectRecovery ----
EXTENDS Naturals, FiniteSets
\* One disconnect, no user intervention. A recurrent remote cleanup error exhausts the documented six platform retries.
VARIABLES closing, appWake, failures, platform, done
vars == <<closing, appWake, failures, platform, done>>

Init ==
    /\ closing = FALSE
    /\ appWake = FALSE
    /\ failures = 0
    /\ platform = FALSE
    /\ done = FALSE

TypeOK ==
    /\ closing \in BOOLEAN
    /\ appWake \in BOOLEAN
    /\ failures \in 0..7
    /\ platform \in BOOLEAN
    /\ done \in BOOLEAN

\* closeConnection persists closing and a backup alarm before attempting remote cleanup.
Disconnect ==
    /\ ~closing /\ ~done
    /\ closing' = (TRUE)
    /\ appWake' = (TRUE)
    /\ UNCHANGED <<failures, platform, done>>

\* alarm consumes its wake then takes the closing branch before setting its normal backup; finishDisconnect throws. Only platform retries remain.
FailCleanupAlarm ==
    /\ closing /\ (appWake \/ platform) /\ failures<7
    /\ appWake' = (FALSE)
    /\ failures' = (failures+1)
    /\ platform' = (failures<6)
    /\ UNCHANGED <<closing, done>>

\* Cleanup succeeds within the available attempts.
Finish ==
    /\ closing /\ (appWake \/ platform)
    /\ closing' = (FALSE)
    /\ done' = (TRUE)
    /\ appWake' = (FALSE)
    /\ platform' = (FALSE)
    /\ UNCHANGED <<failures>>

Next == Disconnect \/ FailCleanupAlarm \/ Finish
Spec == Init /\ [][Next]_vars

ClosingCanRetry == closing => (appWake \/ platform)
====
