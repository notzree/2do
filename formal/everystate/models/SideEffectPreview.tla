---- MODULE SideEffectPreview ----
EXTENDS Naturals, FiniteSets
\* Preview statements run in a rollback transaction; approval re-runs the effects and must match the reviewed diff.
VARIABLES data, preview, rev, authorized
vars == <<data, preview, rev, authorized>>

Init ==
    /\ data = 0
    /\ preview = "none"
    /\ rev = 0
    /\ authorized = FALSE

TypeOK ==
    /\ data \in 0..2
    /\ preview \in {"none", "one"}
    /\ rev \in 0..1
    /\ authorized \in BOOLEAN

\* UserPlanner.runAgentChange(preview) begins capture, computes and rolls back.
Preview ==
    /\ preview="none" /\ data=0
    /\ preview' = ("one")
    /\ UNCHANGED <<data, rev, authorized>>

\* Concurrent user changes reviewed field.
OtherEdit ==
    /\ data=0
    /\ data' = (2)
    /\ rev' = (1)
    /\ UNCHANGED <<preview, authorized>>

\* AgentInbox.apply compares captured before/after within transaction.
Approve ==
    /\ preview="one" /\ data=0
    /\ data' = (1)
    /\ authorized' = (TRUE)
    /\ UNCHANGED <<preview, rev>>

\* On mismatch the transaction rolls back.
Refuse ==
    /\ preview="one" /\ data=2
    /\ preview' = ("none")
    /\ UNCHANGED <<data, rev, authorized>>

Next == Preview \/ OtherEdit \/ Approve \/ Refuse
Spec == Init /\ [][Next]_vars

PreviewIsNotCommit == data=1 => authorized
====
