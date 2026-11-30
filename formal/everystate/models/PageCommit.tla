---- MODULE PageCommit ----
EXTENDS Naturals, FiniteSets
\* One new task, a phase of notebook capture/inference, and a competing page write.
VARIABLES rev, captured, task, ref, receipt, conflict
vars == <<rev, captured, task, ref, receipt, conflict>>

Init ==
    /\ rev = 0
    /\ captured = FALSE
    /\ task = FALSE
    /\ ref = FALSE
    /\ receipt = FALSE
    /\ conflict = FALSE

TypeOK ==
    /\ rev \in 0..2
    /\ captured \in BOOLEAN
    /\ task \in BOOLEAN
    /\ ref \in BOOLEAN
    /\ receipt \in BOOLEAN
    /\ conflict \in BOOLEAN

\* Notebook.saveDay hashes command and may await extraction outside the transaction.
Prepare ==
    /\ ~captured
    /\ captured' = (TRUE)
    /\ UNCHANGED <<rev, task, ref, receipt, conflict>>

\* Another editor commits an unrelated document.
OtherSave ==
    /\ rev=0
    /\ rev' = (1)
    /\ UNCHANGED <<captured, task, ref, receipt, conflict>>

\* Revision rechecked, task and reference written in one transaction.
Commit ==
    /\ captured /\ rev=0
    /\ rev' = (1)
    /\ task' = (TRUE)
    /\ ref' = (TRUE)
    /\ receipt' = (TRUE)
    /\ UNCHANGED <<captured, conflict>>

\* Same command and immediately following revision returns existing page.
Replay ==
    /\ receipt /\ rev=1
    /\ receipt' = (TRUE)
    /\ UNCHANGED <<rev, captured, task, ref, conflict>>

\* Conflicting older base, no task creation.
RefuseConflict ==
    /\ captured /\ rev>0 /\ ~receipt
    /\ conflict' = (TRUE)
    /\ UNCHANGED <<rev, captured, task, ref, receipt>>

\* SqlitePlannerDatabase.remove removes references and task atomically.
DeleteTask ==
    /\ task
    /\ task' = (FALSE)
    /\ ref' = (FALSE)
    /\ rev' = (2)
    /\ receipt' = (FALSE)
    /\ UNCHANGED <<captured, conflict>>

Next == Prepare \/ OtherSave \/ Commit \/ Replay \/ RefuseConflict \/ DeleteTask
Spec == Init /\ [][Next]_vars

NoDanglingReference == ref=task
ReceiptMatches == receipt => (ref /\ task)
====
