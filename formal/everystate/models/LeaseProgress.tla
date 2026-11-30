---- MODULE LeaseProgress ----
EXTENDS Naturals, FiniteSets
\* One due extraction request. A fair alarm runs; each claimed provider call either succeeds or times out, exhausting a budget of three.
VARIABLES phase, attempt
vars == <<phase, attempt>>

Init ==
    /\ phase = "due"
    /\ attempt = 0

TypeOK ==
    /\ phase \in {"due", "leased", "success", "failed"}
    /\ attempt \in 0..3

\* ExtractionQueue.claimDue or classification.claimDue: take a due attempt.
Claim ==
    /\ phase="due" /\ attempt<3
    /\ phase' = ("leased")
    /\ attempt' = (attempt+1)

\* Provider success commits job completion.
Complete ==
    /\ phase="leased"
    /\ phase' = ("success")
    /\ UNCHANGED <<attempt>>

\* Timeout/failure transitions to retry or terminal state after budget.
Timeout ==
    /\ phase="leased"
    /\ phase' = (IF attempt=3 THEN "failed" ELSE "due")
    /\ UNCHANGED <<attempt>>

Next == Claim \/ Complete \/ Timeout
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

BoundedAttempts == attempt<=3
EventuallyTerminal == <> (phase \in {"success","failed"})
====
