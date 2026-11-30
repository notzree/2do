---- MODULE CalendarScan ----
EXTENDS Naturals, FiniteSets
\* Two provider pages. Sweep absence only after the complete import; a webhook arriving mid-run schedules a fresh scan.
VARIABLES stage, page, swept, wake, seen, delay
vars == <<stage, page, swept, wake, seen, delay>>

Init ==
    /\ stage = "idle"
    /\ page = 0
    /\ swept = FALSE
    /\ wake = 0
    /\ seen = 0
    /\ delay = "normal"

TypeOK ==
    /\ stage \in {"idle", "import", "sweep", "export"}
    /\ page \in 0..2
    /\ swept \in BOOLEAN
    /\ wake \in 0..1
    /\ seen \in 0..1
    /\ delay \in {"normal", "soon"}

\* calendars initializes scan and alarm snapshots wake.
Begin ==
    /\ stage="idle"
    /\ stage' = ("import")
    /\ page' = (0)
    /\ swept' = (FALSE)
    /\ seen' = (wake)
    /\ UNCHANGED <<wake, delay>>

\* Each provider result is applied before advancing frozen cursor.
Page ==
    /\ stage="import" /\ page<2
    /\ page' = (page+1)
    /\ stage' = (IF page=1 THEN "sweep" ELSE "import")
    /\ UNCHANGED <<swept, wake, seen, delay>>

\* finishCalendarImport then export.
Sweep ==
    /\ stage="sweep"
    /\ swept' = (TRUE)
    /\ stage' = ("export")
    /\ UNCHANGED <<page, wake, seen, delay>>

\* wake changes marker and schedules an alarm.
Webhook ==
    /\ wake=0
    /\ wake' = (1)
    /\ UNCHANGED <<stage, page, swept, seen, delay>>

\* Final transaction checks marker changed while processing.
Finish ==
    /\ stage="export"
    /\ stage' = ("idle")
    /\ delay' = (IF wake#seen THEN "soon" ELSE "normal")
    /\ UNCHANGED <<page, swept, wake, seen>>

Next == Begin \/ Page \/ Sweep \/ Webhook \/ Finish
Spec == Init /\ [][Next]_vars

SweepAfterPages == swept => page=2
====
