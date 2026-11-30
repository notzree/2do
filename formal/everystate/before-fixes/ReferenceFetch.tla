---- MODULE ReferenceFetch ----
EXTENDS Naturals, FiniteSets
\* One mounted editor with an embedded task. Network recovers after the first label request fails.
VARIABLES state, online, changed
vars == <<state, online, changed>>

Init ==
    /\ state = "noRef"
    /\ online = TRUE
    /\ changed = FALSE

TypeOK ==
    /\ state \in {"noRef", "fetching", "failed", "loaded"}
    /\ online \in BOOLEAN
    /\ changed \in BOOLEAN

\* collectReferences changes refKey and starts effect.
Embed ==
    /\ state="noRef"
    /\ state' = ("fetching")
    /\ UNCHANGED <<online, changed>>

\* request resolves and sets titles.
FetchOK ==
    /\ state="fetching" /\ online
    /\ state' = ("loaded")
    /\ UNCHANGED <<online, changed>>

\* Shared reference effect catches the rejection and records no retry.
TransientFailure ==
    /\ state="fetching"
    /\ state' = ("failed")
    /\ online' = (FALSE)
    /\ UNCHANGED <<changed>>

\* Browser goes back online, refKey and viewer are unchanged.
NetworkReturns ==
    /\ ~online
    /\ online' = (TRUE)
    /\ UNCHANGED <<state, changed>>

\* Changing the reference set runs the effect again.
OtherReferenceChanges ==
    /\ state="failed" /\ ~changed
    /\ state' = ("fetching")
    /\ changed' = (TRUE)
    /\ UNCHANGED <<online>>

Next == Embed \/ FetchOK \/ TransientFailure \/ NetworkReturns \/ OtherReferenceChanges
Spec == Init /\ [][Next]_vars

RecoveryScheduled == (state="failed" /\ online) => FALSE
====
