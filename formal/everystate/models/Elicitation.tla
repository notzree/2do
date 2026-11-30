---- MODULE Elicitation ----
EXTENDS Naturals, FiniteSets
\* One connector prompt and one continuation. The form/URL response is bound to prompt metadata and accepted only once.
VARIABLES phase, answer, deliveries
vars == <<phase, answer, deliveries>>

Init ==
    /\ phase = "requested"
    /\ answer = 0
    /\ deliveries = 0

TypeOK ==
    /\ phase \in {"requested", "queued", "settled", "stale"}
    /\ answer \in 0..2
    /\ deliveries \in 0..1

\* decide validates current provider prompt and stores immutable reply.
AnswerA ==
    /\ phase="requested"
    /\ phase' = ("queued")
    /\ answer' = (1)
    /\ UNCHANGED <<deliveries>>

\* Alternative supported answer.
AnswerB ==
    /\ phase="requested"
    /\ phase' = ("queued")
    /\ answer' = (2)
    /\ UNCHANGED <<deliveries>>

\* Matching replay yields existing receipt.
Repeat ==
    /\ phase="queued"
    /\ answer' = (answer)
    /\ UNCHANGED <<phase, deliveries>>

\* Expiry while waiting invalidates the prompt.
Expire ==
    /\ phase="requested"
    /\ phase' = ("stale")
    /\ UNCHANGED <<answer, deliveries>>

\* Deliver the saved reply; receiver idempotency is assumed for retried calls.
Resume ==
    /\ phase="queued"
    /\ phase' = ("settled")
    /\ deliveries' = (1)
    /\ UNCHANGED <<answer>>

Next == AnswerA \/ AnswerB \/ Repeat \/ Expire \/ Resume
Spec == Init /\ [][Next]_vars

AnsweredForResume == phase="settled" => (answer#0 /\ deliveries=1)
NoStaleDelivery == phase="stale" => deliveries=0
====
