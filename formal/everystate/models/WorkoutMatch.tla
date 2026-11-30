---- MODULE WorkoutMatch ----
EXTENDS Naturals, FiniteSets
\* One wearable session and two candidates. A reviewed existing task must match the recorded revision; user-managed completion is preserved on withdrawal.
VARIABLES link, rev, done, ours, overwritten
vars == <<link, rev, done, ours, overwritten>>

Init ==
    /\ link = "new"
    /\ rev = 0
    /\ done = FALSE
    /\ ours = FALSE
    /\ overwritten = FALSE

TypeOK ==
    /\ link \in {"new", "review", "matched", "dismissed", "withdrawn"}
    /\ rev \in 0..1
    /\ done \in BOOLEAN
    /\ ours \in BOOLEAN
    /\ overwritten \in BOOLEAN

\* WorkoutTracking.project emits one pending question with a candidate snapshot.
Ambiguous ==
    /\ link="new"
    /\ link' = ("review")
    /\ UNCHANGED <<rev, done, ours, overwritten>>

\* decide reruns candidate match and validates revision.
Answer ==
    /\ link="review" /\ rev=0
    /\ link' = ("matched")
    /\ done' = (TRUE)
    /\ ours' = (~done)
    /\ UNCHANGED <<rev, overwritten>>

\* Dismiss a matching question.
Pass ==
    /\ link="review"
    /\ link' = ("dismissed")
    /\ UNCHANGED <<rev, done, ours, overwritten>>

\* A user change of completion clears completedHere.
ManualEdit ==
    /\ rev=0
    /\ rev' = (1)
    /\ done' = (~done)
    /\ ours' = (FALSE)
    /\ UNCHANGED <<link, overwritten>>

\* remove restores completion only when this import owned it, without a manual log.
Withdraw ==
    /\ link="matched"
    /\ link' = ("withdrawn")
    /\ done' = (IF ours THEN FALSE ELSE done)
    /\ overwritten' = (ours /\ rev=1)
    /\ UNCHANGED <<rev, ours>>

Next == Ambiguous \/ Answer \/ Pass \/ ManualEdit \/ Withdraw
Spec == Init /\ [][Next]_vars

KeepUserCompletion == ~overwritten
====
