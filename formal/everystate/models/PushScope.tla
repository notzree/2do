---- MODULE PushScope ----
EXTENDS Naturals, FiniteSets
\* One browser and two planner identities. Service worker displays only matching payload scope against the last persisted cache marker.
VARIABLES marker, notice, shown, observedMarker
vars == <<marker, notice, shown, observedMarker>>

Init ==
    /\ marker = 0
    /\ notice = 0
    /\ shown = FALSE
    /\ observedMarker = 0

TypeOK ==
    /\ marker \in 0..2
    /\ notice \in 0..2
    /\ shown \in BOOLEAN
    /\ observedMarker \in 0..2

\* rememberPushScope puts current scope in CacheStorage.
ActivateA ==
    /\ TRUE
    /\ marker' = (1)
    /\ UNCHANGED <<notice, shown, observedMarker>>

\* Account switch updates cache marker.
ActivateB ==
    /\ TRUE
    /\ marker' = (2)
    /\ UNCHANGED <<notice, shown, observedMarker>>

\* agent-worker push handler samples cached active scope and compares.
ReceiveA ==
    /\ TRUE
    /\ notice' = (1)
    /\ observedMarker' = (marker)
    /\ shown' = (marker=1)
    /\ UNCHANGED <<marker>>

\* Receive second-account payload.
ReceiveB ==
    /\ TRUE
    /\ notice' = (2)
    /\ observedMarker' = (marker)
    /\ shown' = (marker=2)
    /\ UNCHANGED <<marker>>

Next == ActivateA \/ ActivateB \/ ReceiveA \/ ReceiveB
Spec == Init /\ [][Next]_vars

DisplayMatchesReadMarker == shown => notice=observedMarker
====
