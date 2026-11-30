---- MODULE ReceiptGroup ----
EXTENDS Naturals, FiniteSets
\* One reviewed operation waits for two provider writes. Distinct per-resource keys and a remaining count make settlement monotone.
VARIABLES left, right, outcome
vars == <<left, right, outcome>>

Init ==
    /\ left = TRUE
    /\ right = TRUE
    /\ outcome = "awaiting"

TypeOK ==
    /\ left \in BOOLEAN
    /\ right \in BOOLEAN
    /\ outcome \in {"awaiting", "applied", "failed"}

\* AgentCalendarReceipts.finish decrements remaining; excludes previously failed outcomes.
LeftOK ==
    /\ left
    /\ left' = (FALSE)
    /\ outcome' = (IF right \/ outcome="failed" THEN outcome ELSE "applied")
    /\ UNCHANGED <<right>>

\* Resolve second distinct target.
RightOK ==
    /\ right
    /\ right' = (FALSE)
    /\ outcome' = (IF left \/ outcome="failed" THEN outcome ELSE "applied")
    /\ UNCHANGED <<left>>

\* Failed/unknown export cancels this receipt, later successes cannot reverse failure.
LeftFails ==
    /\ left
    /\ left' = (FALSE)
    /\ outcome' = ("failed")
    /\ UNCHANGED <<right>>

\* Other suboperation fails.
RightFails ==
    /\ right
    /\ right' = (FALSE)
    /\ outcome' = ("failed")
    /\ UNCHANGED <<left>>

Next == LeftOK \/ RightOK \/ LeftFails \/ RightFails
Spec == Init /\ [][Next]_vars

AllConfirmed == outcome="applied" => (~left /\ ~right)
NoDanglingEnd == (~left /\ ~right) => outcome#"awaiting"
====
