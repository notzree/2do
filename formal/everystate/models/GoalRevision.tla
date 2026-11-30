---- MODULE GoalRevision ----
EXTENDS Naturals, FiniteSets
\* A goal revision guards progress, links, manual achievement, subtype and check-in edits.
VARIABLES rev, draftRev, draft, saved, staleWrite
vars == <<rev, draftRev, draft, saved, staleWrite>>

Init ==
    /\ rev = 0
    /\ draftRev = 0
    /\ draft = FALSE
    /\ saved = FALSE
    /\ staleWrite = FALSE

TypeOK ==
    /\ rev \in 0..2
    /\ draftRev \in 0..2
    /\ draft \in BOOLEAN
    /\ saved \in BOOLEAN
    /\ staleWrite \in BOOLEAN

\* Read a goal into form/base revision.
Open ==
    /\ ~draft
    /\ draft' = (TRUE)
    /\ draftRev' = (rev)
    /\ saved' = (FALSE)
    /\ UNCHANGED <<rev, staleWrite>>

\* Independent accepted edit rotates revision.
AnotherEdit ==
    /\ rev<2
    /\ rev' = (rev+1)
    /\ UNCHANGED <<draftRev, draft, saved, staleWrite>>

\* PlannerGoals.edit checks revision before db.update.
Confirm ==
    /\ draft /\ draftRev=rev /\ rev<2
    /\ draft' = (FALSE)
    /\ saved' = (TRUE)
    /\ rev' = (rev+1)
    /\ staleWrite' = (draftRev#rev)
    /\ UNCHANGED <<draftRev>>

\* A stale local draft can be reread.
Refuse ==
    /\ draft /\ draftRev#rev
    /\ draft' = (FALSE)
    /\ UNCHANGED <<rev, draftRev, saved, staleWrite>>

Next == Open \/ AnotherEdit \/ Confirm \/ Refuse
Spec == Init /\ [][Next]_vars

NoStaleGoal == ~staleWrite
====
