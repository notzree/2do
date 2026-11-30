---- MODULE CalendarDeletion ----
EXTENDS Naturals, FiniteSets
\* Deletion is separately authorized for current local revision and matching remote base/ETag. Subsequent planner writes are blocked while reserved.
VARIABLES rev, request, remote, local, changed
vars == <<rev, request, remote, local, changed>>

Init ==
    /\ rev = 0
    /\ request = "none"
    /\ remote = TRUE
    /\ local = TRUE
    /\ changed = FALSE

TypeOK ==
    /\ rev \in 0..1
    /\ request \in {"none", "requested", "reserved", "done", "conflict"}
    /\ remote \in BOOLEAN
    /\ local \in BOOLEAN
    /\ changed \in BOOLEAN

\* requestCalendarDeletion binds requested revision 0.
Ask ==
    /\ request="none" /\ rev=0
    /\ request' = ("requested")
    /\ UNCHANGED <<rev, remote, local, changed>>

\* Ordinary local edits call guardCalendarDeletion.
Edit ==
    /\ request#"reserved" /\ local /\ rev=0
    /\ rev' = (1)
    /\ UNCHANGED <<request, remote, local, changed>>

\* Concurrent provider changes invalidate conditional deletion.
ProviderChange ==
    /\ request="requested"
    /\ changed' = (TRUE)
    /\ UNCHANGED <<rev, request, remote, local>>

\* reconcileExport + beginCalendarDeletion check marker/base/revision.
Begin ==
    /\ request="requested"
    /\ request' = (IF rev=0 /\ ~changed THEN "reserved" ELSE "conflict")
    /\ UNCHANGED <<rev, remote, local, changed>>

\* Provider accepts conditional delete, or missing remote after a lost reply.
RemoteDelete ==
    /\ request="reserved"
    /\ remote' = (FALSE)
    /\ UNCHANGED <<rev, request, local, changed>>

\* finishCalendarExport checks reservation and before.revision.
LocalDelete ==
    /\ request="reserved" /\ ~remote
    /\ local' = (FALSE)
    /\ request' = ("done")
    /\ UNCHANGED <<rev, remote, changed>>

Next == Ask \/ Edit \/ ProviderChange \/ Begin \/ RemoteDelete \/ LocalDelete
Spec == Init /\ [][Next]_vars

ReservationFreezesRev == request="reserved" => rev=0
LocalAfterProvider == ~local => ~remote
====
