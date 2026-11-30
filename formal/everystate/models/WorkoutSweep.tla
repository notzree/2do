---- MODULE WorkoutSweep ----
EXTENDS Naturals, FiniteSets
\* Two-page baseline; deletion and replacement occur only on a terminal page with matching installation epoch.
VARIABLES epoch, scanEpoch, phase, original, fresh, seenFresh, applied
vars == <<epoch, scanEpoch, phase, original, fresh, seenFresh, applied>>

Init ==
    /\ epoch = 0
    /\ scanEpoch = 0
    /\ phase = "idle"
    /\ original = TRUE
    /\ fresh = FALSE
    /\ seenFresh = FALSE
    /\ applied = 0

TypeOK ==
    /\ epoch \in 0..1
    /\ scanEpoch \in 0..1
    /\ phase \in {"idle", "first", "staged", "complete", "paused"}
    /\ original \in BOOLEAN
    /\ fresh \in BOOLEAN
    /\ seenFresh \in BOOLEAN
    /\ applied \in 0..1

\* importWorkoutPage freezes epoch, identity and window.
Begin ==
    /\ phase="idle"
    /\ phase' = ("first")
    /\ scanEpoch' = (epoch)
    /\ UNCHANGED <<epoch, original, fresh, seenFresh, applied>>

\* FitnessImports.apply stages page without changing published rows.
Stage ==
    /\ phase="first" /\ epoch=scanEpoch
    /\ phase' = ("staged")
    /\ seenFresh' = (TRUE)
    /\ UNCHANGED <<epoch, scanEpoch, original, fresh, applied>>

\* Plugin disable/reinstall invalidates supplied epoch.
Disable ==
    /\ epoch=0
    /\ epoch' = (1)
    /\ UNCHANGED <<scanEpoch, phase, original, fresh, seenFresh, applied>>

\* UserPlanner verifies epoch; transaction applies rows + withdrawal and stores completed scan.
FinalPage ==
    /\ phase="staged" /\ scanEpoch=epoch
    /\ phase' = ("complete")
    /\ original' = (FALSE)
    /\ fresh' = (TRUE)
    /\ applied' = (1)
    /\ UNCHANGED <<epoch, scanEpoch, seenFresh>>

\* A stale scan cannot publish.
Paused ==
    /\ phase \in {"first","staged"} /\ epoch#scanEpoch
    /\ phase' = ("paused")
    /\ UNCHANGED <<epoch, scanEpoch, original, fresh, seenFresh, applied>>

\* workout-completed-scan fence makes same scan id return success without republishing.
Replay ==
    /\ phase="complete"
    /\ applied' = (applied)
    /\ UNCHANGED <<epoch, scanEpoch, phase, original, fresh, seenFresh>>

Next == Begin \/ Stage \/ Disable \/ FinalPage \/ Paused \/ Replay
Spec == Init /\ [][Next]_vars

StageDoesNotWithdraw == phase="staged" => original
PublishedWithSnapshot == fresh => (seenFresh /\ ~original /\ applied=1)
====
