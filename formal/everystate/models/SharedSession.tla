---- MODULE SharedSession ----
EXTENDS Naturals, FiniteSets
\* Manual deep link for an authenticated owner; the day was never enabled.
VARIABLES owned, created, session, socket, tries
vars == <<owned, created, session, socket, tries>>

Init ==
    /\ owned = TRUE
    /\ created = FALSE
    /\ session = "unchecked"
    /\ socket = "idle"
    /\ tries = 0

TypeOK ==
    /\ owned \in BOOLEAN
    /\ created \in BOOLEAN
    /\ session \in {"unchecked", "ok", "missing"}
    /\ socket \in {"idle", "connected", "failed"}
    /\ tries \in 0..2

\* Explicit POST open seeds shared_day.
OpenDay ==
    /\ ~created
    /\ created' = (TRUE)
    /\ UNCHANGED <<owned, session, socket, tries>>

\* After authorization, session requires a room row. A missing room gets terminal HTTP 404.
GetSession ==
    /\ session="unchecked"
    /\ session' = (IF created THEN "ok" ELSE "missing")
    /\ UNCHANGED <<owned, created, socket, tries>>

\* SharedDays.connect additionally requires room(day).
Upgrade ==
    /\ session="ok" /\ socket="idle"
    /\ socket' = (IF created THEN "connected" ELSE "failed")
    /\ UNCHANGED <<owned, created, session, tries>>

\* 1006 reconnect probes the same session endpoint and attempts another socket.
Retry ==
    /\ socket="failed" /\ tries<2
    /\ socket' = ("idle")
    /\ session' = ("unchecked")
    /\ tries' = (tries+1)
    /\ UNCHANGED <<owned, created>>

Next == OpenDay \/ GetSession \/ Upgrade \/ Retry
Spec == Init /\ [][Next]_vars

ProbeMeansRoomExists == session="ok" => created
MissingStopsRetry == ~created => tries<2
====
