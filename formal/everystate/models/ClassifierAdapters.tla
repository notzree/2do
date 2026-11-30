---- MODULE ClassifierAdapters ----
EXTENDS Naturals, FiniteSets
\* A provider batch can partially succeed. Omitted inputs are retried independently; a snapshot with missing required scores is never settled as a decision.
VARIABLES sent, first, second
vars == <<sent, first, second>>

Init ==
    /\ sent = FALSE
    /\ first = "pending"
    /\ second = "pending"

TypeOK ==
    /\ sent \in BOOLEAN
    /\ first \in {"pending", "done", "retry"}
    /\ second \in {"pending", "done", "retry"}

\* ClefTaskClassifier.classify wraps independent task calls in allSettled.
Dispatch ==
    /\ ~sent
    /\ sent' = (TRUE)
    /\ UNCHANGED <<first, second>>

\* Both task score sets validate at settlement.
Full ==
    /\ sent /\ first="pending"
    /\ first' = ("done")
    /\ second' = ("done")
    /\ UNCHANGED <<sent>>

\* Only fulfilled task returned, absent task has no scores.
Partial ==
    /\ sent /\ first="pending"
    /\ first' = ("done")
    /\ second' = ("retry")
    /\ UNCHANGED <<sent>>

\* Empty/rejected provider response handled as missing scores.
TotalError ==
    /\ sent /\ first="pending"
    /\ first' = ("retry")
    /\ second' = ("retry")
    /\ UNCHANGED <<sent>>

Next == Dispatch \/ Full \/ Partial \/ TotalError
Spec == Init /\ [][Next]_vars

DecisionsRequireBatch == (first="done" \/ second="done") => sent
====
