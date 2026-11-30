---- MODULE HealthTracking ----
EXTENDS Naturals, FiniteSets
\* Provider supports selective consent. Connector grant and planner tracking epoch are different durable commits.
VARIABLES grant, track, planner, step, timer, scanned
vars == <<grant, track, planner, step, timer, scanned>>

Init ==
    /\ grant = "none"
    /\ track = FALSE
    /\ planner = FALSE
    /\ step = "start"
    /\ timer = FALSE
    /\ scanned = FALSE

TypeOK ==
    /\ grant \in {"none", "activity", "sleepOnly"}
    /\ track \in BOOLEAN
    /\ planner \in BOOLEAN
    /\ step \in {"start", "persisted", "interrupted", "ready"}
    /\ timer \in BOOLEAN
    /\ scanned \in BOOLEAN

\* GoogleConnection.complete stores both requested switches with activity permission and at least one recovery permission.
AcceptActivity ==
    /\ step="start"
    /\ grant' = ("activity")
    /\ track' = (TRUE)
    /\ step' = ("persisted")
    /\ timer' = (TRUE)
    /\ UNCHANGED <<planner, scanned>>

\* A verified sleep-only grant enables recovery but normalizes the unsupported tracking option to off.
AcceptSleepOnly ==
    /\ step="start"
    /\ grant' = ("sleepOnly")
    /\ track' = FALSE
    /\ step' = ("persisted")
    /\ timer' = (TRUE)
    /\ UNCHANGED <<planner, scanned>>

\* After durable grant commit, complete calls setWorkoutTracking on the separate planner.
Propagate ==
    /\ step="persisted"
    /\ planner' = track
    /\ step' = ("ready")
    /\ UNCHANGED <<grant, track, timer, scanned>>

\* Restart or interruption between the two commits.
Interrupt ==
    /\ step="persisted"
    /\ step' = ("interrupted")
    /\ UNCHANGED <<grant, track, planner, timer, scanned>>

\* An alarm reconciles the epoch through an acknowledged idempotent RPC before importing.
Alarm ==
    /\ timer /\ step \in {"ready","interrupted"}
    /\ scanned' = TRUE
    /\ planner' = track
    /\ UNCHANGED <<grant, track, step, timer>>

\* Successful setHealthOptions sets planner and grant off.
Disable ==
    /\ track /\ step#"persisted"
    /\ track' = (FALSE)
    /\ planner' = (FALSE)
    /\ UNCHANGED <<grant, step, timer, scanned>>

Next == AcceptActivity \/ AcceptSleepOnly \/ Propagate \/ Interrupt \/ Alarm \/ Disable
Spec == Init /\ [][Next]_vars

EnabledHasActivity == track => grant="activity"
CompletedSyncHasTrackingEpoch == (scanned /\ track /\ grant="activity") => planner
====
