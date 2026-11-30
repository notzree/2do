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

\* chatbar.tsx busy form branch calls client.abort() for typed stop/cancel.
SubmitStop ==
    /\ draft="stop" /\ ~pending
    /\ pending' = (TRUE)
    /\ UNCHANGED <<draft, newer, acked>>

\* textarea readOnly is composer.admitting || decide.isPending, both false during this abort.
TypeNext ==
    /\ pending
    /\ draft' = ("next")
    /\ newer' = (TRUE)
    /\ UNCHANGED <<pending, acked>>

\* Successful abort then calls setDraft(id, "").
AbortAck ==
    /\ pending
    /\ pending' = (FALSE)
    /\ acked' = (TRUE)
    /\ draft' = ("empty")
    /\ UNCHANGED <<newer>>

Next == SubmitStop \/ TypeNext \/ AbortAck
Spec == Init /\ [][Next]_vars

NextMessageSurvives == (newer /\ acked) => draft="next"
====
