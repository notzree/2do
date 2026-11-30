---- MODULE ReviewUndo ----
EXTENDS Naturals, FiniteSets
\* Fixed-event proposal tied to an original revision; an undo requires the exact accepted revision and schedule.
VARIABLES rev, state, restoredOverEdit
vars == <<rev, state, restoredOverEdit>>

Init ==
    /\ rev = 0
    /\ state = "pending"
    /\ restoredOverEdit = FALSE

TypeOK ==
    /\ rev \in 0..2
    /\ state \in {"pending", "accepted", "rejected", "undone", "stale"}
    /\ restoredOverEdit \in BOOLEAN

\* Review.decide checks the task then writes the calendar change.
Accept ==
    /\ state="pending" /\ rev=0
    /\ rev' = (1)
    /\ state' = ("accepted")
    /\ UNCHANGED <<restoredOverEdit>>

\* Reject pending or stale.
Reject ==
    /\ state \in {"pending","stale"}
    /\ state' = ("rejected")
    /\ UNCHANGED <<rev, restoredOverEdit>>

\* User changes this task after read or approval.
OtherEdit ==
    /\ rev<2
    /\ rev' = (rev+1)
    /\ state' = (IF state="pending" THEN "stale" ELSE state)
    /\ UNCHANGED <<restoredOverEdit>>

\* Review.undo requires acceptedRevision and matching applied fields.
Undo ==
    /\ state="accepted" /\ rev=1
    /\ rev' = (2)
    /\ state' = ("undone")
    /\ restoredOverEdit' = (rev#1)

Next == Accept \/ Reject \/ OtherEdit \/ Undo
Spec == Init /\ [][Next]_vars

UndoPreservesOtherEdit == ~restoredOverEdit
====
