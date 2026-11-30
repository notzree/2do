---- MODULE CalendarSync ----
EXTENDS Naturals, FiniteSets
\* One local and remote field; when both diverge, a different simultaneous edit is a conflict.
VARIABLES base, local, remote, state, bad
vars == <<base, local, remote, state, bad>>

Init ==
    /\ base = 0
    /\ local = 0
    /\ remote = 0
    /\ state = "linked"
    /\ bad = FALSE

TypeOK ==
    /\ base \in 0..2
    /\ local \in 0..2
    /\ remote \in 0..2
    /\ state \in {"linked", "conflict", "detached"}
    /\ bad \in BOOLEAN

\* Planner.update changes local field.
LocalEdit ==
    /\ state="linked" /\ local<2
    /\ local' = (local+1)
    /\ UNCHANGED <<base, remote, state, bad>>

\* Calendar provider changes same field independently.
RemoteEdit ==
    /\ state="linked" /\ remote<2
    /\ remote' = (remote+1)
    /\ UNCHANGED <<base, local, state, bad>>

\* mergeFields with bidirectional sync and ETag precondition.
Reconcile ==
    /\ state="linked"
    /\ state' = (IF local#base /\ remote#base /\ local#remote THEN "conflict" ELSE "linked")
    /\ base' = (IF local#base /\ remote#base /\ local#remote THEN base ELSE IF local#base THEN local ELSE remote)
    /\ local' = (IF local=base THEN remote ELSE local)
    /\ remote' = (IF remote=base THEN local ELSE remote)
    /\ bad' = ((local#base /\ remote#base /\ local#remote /\ (local=base \/ remote=base)))

\* Removed remote with known base detaches, preserves local event.
Detach ==
    /\ state="linked"
    /\ state' = ("detached")
    /\ UNCHANGED <<base, local, remote, bad>>

Next == LocalEdit \/ RemoteEdit \/ Reconcile \/ Detach
Spec == Init /\ [][Next]_vars

ConflictPreservesBoth == state="conflict" => (local#remote /\ local#base /\ remote#base)
====
