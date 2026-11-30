---- MODULE RoomInitialization ----
EXTENDS Naturals, FiniteSets
\* Lazy SQL schema setup and rollback on a missing day.
VARIABLES schema, memo, room, openFailed
vars == <<schema, memo, room, openFailed>>

Init ==
    /\ schema = FALSE
    /\ memo = FALSE
    /\ room = FALSE
    /\ openFailed = FALSE

TypeOK ==
    /\ schema \in BOOLEAN
    /\ memo \in BOOLEAN
    /\ room \in BOOLEAN
    /\ openFailed \in BOOLEAN

\* SharedDays.list -> read -> transactionSync(reconcile) -> room/tables. Missing day throws; SQLite rolls back DDL.
ReadMissing ==
    /\ ~room /\ ~schema /\ ~memo
    /\ memo' = (TRUE)
    /\ UNCHANGED <<schema, room, openFailed>>

\* serveSharedPage open: authorize -> tables -> open creates a private room.
OpenFirst ==
    /\ ~room /\ (~memo \/ schema)
    /\ schema' = (TRUE)
    /\ memo' = (TRUE)
    /\ room' = (TRUE)
    /\ UNCHANGED <<openFailed>>

\* authorize/tables skips setup because the instance flag survived; open SELECT needs the missing table.
OpenAfterRollback ==
    /\ memo /\ ~schema
    /\ openFailed' = (TRUE)
    /\ UNCHANGED <<schema, memo, room>>

\* Worker eviction discards instance fields, preserving SQLite.
Evict ==
    /\ memo
    /\ memo' = (FALSE)
    /\ UNCHANGED <<schema, room, openFailed>>

Next == ReadMissing \/ OpenFirst \/ OpenAfterRollback \/ Evict
Spec == Init /\ [][Next]_vars

OpenWorks == ~openFailed
RoomHasSchema == room => schema
====
