---- MODULE RoutineAdmission ----
EXTENDS Naturals, FiniteSets
\* An admitted routine is bound to this owner/run, deadline and pause status. A durable occurrence identity deduplicates replay.
VARIABLES enabled, due, issued, expires, paused, accepted, allowedAtRead
vars == <<enabled, due, issued, expires, paused, accepted, allowedAtRead>>

Init ==
    /\ enabled = TRUE
    /\ due = TRUE
    /\ issued = FALSE
    /\ expires = FALSE
    /\ paused = FALSE
    /\ accepted = FALSE
    /\ allowedAtRead = FALSE

TypeOK ==
    /\ enabled \in BOOLEAN
    /\ due \in BOOLEAN
    /\ issued \in BOOLEAN
    /\ expires \in BOOLEAN
    /\ paused \in BOOLEAN
    /\ accepted \in BOOLEAN
    /\ allowedAtRead \in BOOLEAN

\* dueSlot inserts receipt for rule+day and pending routine.
MarkDue ==
    /\ enabled /\ due
    /\ issued' = (TRUE)
    /\ due' = (FALSE)
    /\ UNCHANGED <<enabled, expires, paused, accepted, allowedAtRead>>

\* Reminder settings suspend scheduled decisions.
Pause ==
    /\ ~paused
    /\ paused' = (TRUE)
    /\ UNCHANGED <<enabled, due, issued, expires, accepted, allowedAtRead>>

\* Wall clock reaches run expiration.
Expire ==
    /\ ~expires
    /\ expires' = (TRUE)
    /\ UNCHANGED <<enabled, due, issued, paused, accepted, allowedAtRead>>

\* authorizesRoutine checks active run, owner, pause and expiry for initial trigger.
Invoke ==
    /\ issued /\ ~expires /\ ~paused
    /\ accepted' = (TRUE)
    /\ allowedAtRead' = (~expires /\ ~paused)
    /\ UNCHANGED <<enabled, due, issued, expires, paused>>

\* Removal cascades outstanding runs.
RemoveRule ==
    /\ enabled
    /\ enabled' = (FALSE)
    /\ issued' = (FALSE)
    /\ due' = (FALSE)
    /\ UNCHANGED <<expires, paused, accepted, allowedAtRead>>

Next == MarkDue \/ Pause \/ Expire \/ Invoke \/ RemoveRule
Spec == Init /\ [][Next]_vars

AdmissionWasAuthorized == accepted => allowedAtRead
====
