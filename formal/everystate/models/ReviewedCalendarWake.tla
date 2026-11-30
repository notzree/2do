---- MODULE ReviewedCalendarWake ----
EXTENDS Naturals, FiniteSets
\* One reviewed link/delete. A healthy periodic fallback exists; the immediate notification is separate from saving planner intent.
VARIABLES phase, receipt, wake
vars == <<phase, receipt, wake>>

Init ==
    /\ phase = "reviewed"
    /\ receipt = FALSE
    /\ wake = "periodic"

TypeOK ==
    /\ phase \in {"reviewed", "admitted", "lost", "acknowledged"}
    /\ receipt \in BOOLEAN
    /\ wake \in {"periodic", "immediate"}

\* requestCalendarDeletion or publishCalendar stores durable provider receipt.
AdmitPlanner ==
    /\ phase="reviewed"
    /\ phase' = ("admitted")
    /\ receipt' = (TRUE)
    /\ UNCHANGED <<wake>>

\* Normal queueDeletion/setLink calls wake after the planner confirms.
Wake ==
    /\ phase="admitted"
    /\ phase' = ("acknowledged")
    /\ wake' = ("immediate")
    /\ UNCHANGED <<receipt>>

\* A lost RPC reply or restart prevents subsequent wake.
Interrupt ==
    /\ phase="admitted"
    /\ phase' = ("lost")
    /\ UNCHANGED <<receipt, wake>>

\* executeReviewed explicitly wakes a recovered awaiting-provider receipt before acknowledging it.
Replay ==
    /\ phase="lost" /\ receipt
    /\ phase' = ("acknowledged")
    /\ wake' = "immediate"
    /\ UNCHANGED <<receipt>>

Next == AdmitPlanner \/ Wake \/ Interrupt \/ Replay
Spec == Init /\ [][Next]_vars

AcceptedWakeIsPrompt == phase="acknowledged" => wake="immediate"
====
