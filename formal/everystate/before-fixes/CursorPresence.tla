---- MODULE CursorPresence ----
EXTENDS Naturals, FiniteSets
\* A connected idle peer with a visible cursor. Time is in 15-second ticks.
VARIABLES connected, visible, age, moved
vars == <<connected, visible, age, moved>>

Init ==
    /\ connected = FALSE
    /\ visible = FALSE
    /\ age = 0
    /\ moved = FALSE

TypeOK ==
    /\ connected \in BOOLEAN
    /\ visible \in BOOLEAN
    /\ age \in 0..2
    /\ moved \in BOOLEAN

\* Initial awareness broadcast at vector handshake
Join ==
    /\ ~connected
    /\ connected' = (TRUE)
    /\ visible' = (TRUE)
    /\ age' = (0)
    /\ UNCHANGED <<moved>>

\* Awareness refresh fires update, not change for equal state. SharedDayConnection subscribes to change. Clock advances 15s.
KeepAlive ==
    /\ connected /\ age<2
    /\ age' = (age+1)
    /\ UNCHANGED <<connected, visible, moved>>

\* Awareness removes remote clients at outdatedTimeout (30s).
Expire ==
    /\ connected /\ age=2
    /\ visible' = (FALSE)
    /\ UNCHANGED <<connected, age, moved>>

\* A genuinely changed cursor is forwarded and renews remote presence.
Move ==
    /\ connected
    /\ moved' = (TRUE)
    /\ visible' = (TRUE)
    /\ age' = (0)
    /\ UNCHANGED <<connected>>

Next == Join \/ KeepAlive \/ Expire \/ Move
Spec == Init /\ [][Next]_vars

ConnectedCursorRemains == connected => visible
====
