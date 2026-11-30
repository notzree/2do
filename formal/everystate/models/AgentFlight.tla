---- MODULE AgentFlight ----
EXTENDS Naturals, FiniteSets
\* A Main report is exclusive with another active turn. Lost dispatch reply retains the same durable key.
VARIABLES active, admitted, count, indexed
vars == <<active, admitted, count, indexed>>

Init ==
    /\ active = "idle"
    /\ admitted = FALSE
    /\ count = 0
    /\ indexed = FALSE

TypeOK ==
    /\ active \in {"idle", "human", "report"}
    /\ admitted \in BOOLEAN
    /\ count \in 0..1
    /\ indexed \in BOOLEAN

\* admit checks for report exclusivity and inserts flight.
Human ==
    /\ active="idle" /\ ~indexed
    /\ active' = ("human")
    /\ UNCHANGED <<admitted, count, indexed>>

\* Report requires no competing flight.
Report ==
    /\ active="idle" /\ ~indexed
    /\ active' = ("report")
    /\ UNCHANGED <<admitted, count, indexed>>

\* Flue idempotency for the same key is an explicit external assumption.
Dispatch ==
    /\ active#"idle"
    /\ count' = (1)
    /\ admitted' = (TRUE)
    /\ UNCHANGED <<active, indexed>>

\* project sees settlement; removes matching flight.
Settle ==
    /\ admitted /\ active#"idle"
    /\ active' = ("idle")
    /\ indexed' = (TRUE)
    /\ UNCHANGED <<admitted, count>>

Next == Human \/ Report \/ Dispatch \/ Settle
Spec == Init /\ [][Next]_vars

SettlementHasAdmission == indexed => (admitted /\ count=1)
====
