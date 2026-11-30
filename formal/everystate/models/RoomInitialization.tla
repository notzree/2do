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

\* UserPlanner startup commits shared schema and compatibility migrations before serving requests.
Boot == /\ ~memo /\ schema' = TRUE /\ memo' = TRUE /\ UNCHANGED <<room,openFailed>>
\* A missing room rolls back the read transaction only.
ReadMissing == /\ memo /\ ~room /\ UNCHANGED vars
OpenFirst == /\ memo /\ ~room /\ room' = schema /\ openFailed' = ~schema /\ UNCHANGED <<schema,memo>>
Evict == /\ memo /\ memo' = FALSE /\ UNCHANGED <<schema,room,openFailed>>

Next == Boot \/ ReadMissing \/ OpenFirst \/ Evict
Spec == Init /\ [][Next]_vars

OpenWorks == ~openFailed
RoomHasSchema == room => schema
====
