---- MODULE DeviceAction ----
EXTENDS Naturals, FiniteSets
\* One durable on-device command observed and replayed after tab interruption. Mark executing before dispatch; ambiguous execution becomes unavailable.
VARIABLES phase, applications, reported
vars == <<phase, applications, reported>>

Init ==
    /\ phase = "logged"
    /\ applications = 0
    /\ reported = FALSE

TypeOK ==
    /\ phase \in {"logged", "preview", "executing", "finished", "unknown"}
    /\ applications \in 0..1
    /\ reported \in BOOLEAN

\* executeDeviceCalls -> queueDiff registers review.
Preview ==
    /\ phase="logged"
    /\ phase' = ("preview")
    /\ UNCHANGED <<applications, reported>>

\* approve then persist executing marker before applying in originating view.
Approve ==
    /\ phase="preview"
    /\ phase' = ("executing")
    /\ UNCHANGED <<applications, reported>>

\* One UI action and receipt persisted.
Apply ==
    /\ phase="executing"
    /\ phase' = ("finished")
    /\ applications' = (applications+1)
    /\ UNCHANGED <<reported>>

\* replayCalls sees executing; emits unavailable instead of executing twice.
CrashDuringApply ==
    /\ phase="executing"
    /\ phase' = ("unknown")
    /\ UNCHANGED <<applications, reported>>

\* report() marks only a successful HTTP acknowledgement; retry reuses the same id.
Report ==
    /\ phase \in {"finished","unknown"}
    /\ reported' = (TRUE)
    /\ UNCHANGED <<phase, applications>>

Next == Preview \/ Approve \/ Apply \/ CrashDuringApply \/ Report
Spec == Init /\ [][Next]_vars

ReportedIsTerminal == reported => phase \in {"finished","unknown"}
AtMostOnce == applications<=1
====
