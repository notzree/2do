---- MODULE QueryPolling ----
EXTENDS Naturals, FiniteSets
\* One mounted query, one task: pending classification and extraction independently control its timer; failures become terminal in this abstraction.
VARIABLES phase, extract, snapshot, timer
vars == <<phase, extract, snapshot, timer>>

Init ==
    /\ phase = "idle"
    /\ extract = FALSE
    /\ snapshot = "ready"
    /\ timer = FALSE

TypeOK ==
    /\ phase \in {"idle", "pending", "failed", "done"}
    /\ extract \in BOOLEAN
    /\ snapshot \in {"ready", "busy"}
    /\ timer \in BOOLEAN

\* Backend enqueues classification.
Queue ==
    /\ phase="idle"
    /\ phase' = ("pending")
    /\ UNCHANGED <<extract, snapshot, timer>>

\* Successful classification may enqueue extraction.
Classify ==
    /\ phase="pending"
    /\ phase' = ("done")
    /\ extract' = (TRUE)
    /\ UNCHANGED <<snapshot, timer>>

\* Classifier exhausts retry budget.
Fail ==
    /\ phase="pending"
    /\ phase' = ("failed")
    /\ UNCHANGED <<extract, snapshot, timer>>

\* Extractor removes terminal job.
Extract ==
    /\ extract
    /\ extract' = (FALSE)
    /\ UNCHANGED <<phase, snapshot, timer>>

\* summaryQuery refetchInterval inspects returned summary batch.
Read ==
    /\ TRUE
    /\ snapshot' = (IF phase="pending" \/ extract THEN "busy" ELSE "ready")
    /\ timer' = (phase="pending" \/ extract)
    /\ UNCHANGED <<phase, extract>>

Next == Queue \/ Classify \/ Fail \/ Extract \/ Read
Spec == Init /\ [][Next]_vars

NoIdleTimerForSettledResponse == (snapshot="ready") = ~timer
====
