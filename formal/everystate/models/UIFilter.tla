---- MODULE UIFilter ----
EXTENDS Naturals, FiniteSets
\* Selected subtype filters change the derived rows. A failed summary can be retried and an empty filter restores the unfiltered selection.
VARIABLES filtered, query, shown
vars == <<filtered, query, shown>>

Init ==
    /\ filtered = FALSE
    /\ query = "idle"
    /\ shown = "all"

TypeOK ==
    /\ filtered \in BOOLEAN
    /\ query \in {"idle", "loading", "failed", "settled"}
    /\ shown \in {"all", "pending", "matching", "error"}

\* Select filter triggers hint queries.
Enable ==
    /\ ~filtered
    /\ filtered' = (TRUE)
    /\ query' = ("loading")
    /\ shown' = ("pending")

\* usePlannerTaskHints computes matchingTasks on returned summaries.
Resolve ==
    /\ filtered /\ query="loading"
    /\ query' = ("settled")
    /\ shown' = ("matching")
    /\ UNCHANGED <<filtered>>

\* Query reports failure with retry.
Fail ==
    /\ filtered /\ query="loading"
    /\ query' = ("failed")
    /\ shown' = ("error")
    /\ UNCHANGED <<filtered>>

\* Filtered view calls refetch on failed query.
Retry ==
    /\ filtered /\ query="failed"
    /\ query' = ("loading")
    /\ shown' = ("pending")
    /\ UNCHANGED <<filtered>>

\* Clearing filter restores full list.
Clear ==
    /\ filtered
    /\ filtered' = (FALSE)
    /\ query' = ("idle")
    /\ shown' = ("all")

Next == Enable \/ Resolve \/ Fail \/ Retry \/ Clear
Spec == Init /\ [][Next]_vars

ClearRestoresAll == ~filtered => shown="all"
====
