---- MODULE TimeQuiet ----
EXTENDS Naturals, FiniteSets
\* One 24-hour day abstracted before/within/after quiet period. Pausing suppresses dispatch and quiet-time events defer to the boundary.
VARIABLES time, paused, notice, atQuiet, atPaused
vars == <<time, paused, notice, atQuiet, atPaused>>

Init ==
    /\ time = "before"
    /\ paused = FALSE
    /\ notice = "due"
    /\ atQuiet = FALSE
    /\ atPaused = FALSE

TypeOK ==
    /\ time \in {"before", "quiet", "after"}
    /\ paused \in BOOLEAN
    /\ notice \in {"due", "deferred", "sent"}
    /\ atQuiet \in BOOLEAN
    /\ atPaused \in BOOLEAN

\* Civil time crosses configured boundary.
QuietBegins ==
    /\ time="before"
    /\ time' = ("quiet")
    /\ UNCHANGED <<paused, notice, atQuiet, atPaused>>

\* Quiet interval ends.
QuietEnds ==
    /\ time="quiet"
    /\ time' = ("after")
    /\ UNCHANGED <<paused, notice, atQuiet, atPaused>>

\* configure toggles pause.
Pause ==
    /\ TRUE
    /\ paused' = (~paused)
    /\ UNCHANGED <<time, notice, atQuiet, atPaused>>

\* dueSlot checks pause and afterQuiet before calling emit.
Due ==
    /\ notice#"sent" /\ ~paused
    /\ notice' = (IF time="quiet" THEN "deferred" ELSE "sent")
    /\ atQuiet' = (FALSE)
    /\ atPaused' = (paused)
    /\ UNCHANGED <<time, paused>>

Next == QuietBegins \/ QuietEnds \/ Pause \/ Due
Spec == Init /\ [][Next]_vars

DeferredOnlyFromQuiet == (notice="deferred") => time#"before"
SentWhenEnabled == ~atPaused
====
