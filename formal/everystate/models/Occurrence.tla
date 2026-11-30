---- MODULE Occurrence ----
EXTENDS Naturals, FiniteSets
\* One rule and one anchor. Completing and reopening a task can recreate a slot. The persisted occurrence receipt survives it.
VARIABLES slot, ledger, published, taskDone, snooze
vars == <<slot, ledger, published, taskDone, snooze>>

Init ==
    /\ slot = TRUE
    /\ ledger = FALSE
    /\ published = 0
    /\ taskDone = FALSE
    /\ snooze = "off"

TypeOK ==
    /\ slot \in BOOLEAN
    /\ ledger \in BOOLEAN
    /\ published \in 0..1
    /\ taskDone \in BOOLEAN
    /\ snooze \in {"off", "scheduled", "shown"}

\* taskChanged/reconcile cancels task slot and notice.
CompleteTask ==
    /\ ~taskDone
    /\ taskDone' = (TRUE)
    /\ slot' = (FALSE)
    /\ snooze' = ("off")
    /\ UNCHANGED <<ledger, published>>

\* Recreate same anchor.
Reopen ==
    /\ taskDone
    /\ taskDone' = (FALSE)
    /\ slot' = (TRUE)
    /\ UNCHANGED <<ledger, published, snooze>>

\* emit uses INSERT ... ON CONFLICT DO NOTHING RETURNING.
Due ==
    /\ slot /\ ~taskDone
    /\ slot' = (FALSE)
    /\ ledger' = (TRUE)
    /\ published' = (IF ledger THEN published ELSE published+1)
    /\ UNCHANGED <<taskDone, snooze>>

\* act stores one snooze on the original notice.
Snooze ==
    /\ ledger /\ ~taskDone /\ snooze="off"
    /\ snooze' = ("scheduled")
    /\ UNCHANGED <<slot, ledger, published, taskDone>>

\* dueSnooze clears pending snooze and uses source occurrence id to dedupe.
DeliverSnooze ==
    /\ snooze="scheduled" /\ ~taskDone
    /\ snooze' = ("shown")
    /\ UNCHANGED <<slot, ledger, published, taskDone>>

Next == CompleteTask \/ Reopen \/ Due \/ Snooze \/ DeliverSnooze
Spec == Init /\ [][Next]_vars

NoRepeatOriginal == published<=1
NoCompletedSnooze == taskDone => snooze="off"
====
