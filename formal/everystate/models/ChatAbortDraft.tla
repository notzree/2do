---- MODULE ChatAbortDraft ----
EXTENDS Naturals, FiniteSets
\* One streaming chat, admission is complete. A typed stop command can be followed by more typing before abort resolves.
VARIABLES draft, pending, newer, acked
vars == <<draft, pending, newer, acked>>

Init ==
    /\ draft = "stop"
    /\ pending = FALSE
    /\ newer = FALSE
    /\ acked = FALSE

TypeOK ==
    /\ draft \in {"stop", "next", "empty"}
    /\ pending \in BOOLEAN
    /\ newer \in BOOLEAN
    /\ acked \in BOOLEAN

\* chatbar.tsx busy form branch consumes the typed stop/cancel command when it launches the abort.
SubmitStop ==
    /\ draft="stop" /\ ~pending
    /\ pending' = (TRUE)
    /\ draft' = "empty"
    /\ UNCHANGED <<newer, acked>>

\* textarea readOnly is composer.admitting || decide.isPending, both false during this abort.
TypeNext ==
    /\ pending
    /\ draft' = ("next")
    /\ newer' = (TRUE)
    /\ UNCHANGED <<pending, acked>>

\* Acknowledgement leaves the current input alone.
AbortAck ==
    /\ pending
    /\ pending' = (FALSE)
    /\ acked' = (TRUE)
    /\ UNCHANGED <<draft, newer>>

Next == SubmitStop \/ TypeNext \/ AbortAck
Spec == Init /\ [][Next]_vars

NextMessageSurvives == (newer /\ acked) => draft="next"
====
