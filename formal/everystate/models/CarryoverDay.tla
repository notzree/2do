---- MODULE CarryoverDay ----
EXTENDS Naturals, FiniteSets
\* Two local-day deadlines, with a possibly late wake. One unfinished day-assigned task.
VARIABLES day, wall, taskDay, done, moves
vars == <<day, wall, taskDay, done, moves>>

Init ==
    /\ day = 0
    /\ wall = 0
    /\ taskDay = 0
    /\ done = FALSE
    /\ moves = 0

TypeOK ==
    /\ day \in 0..2
    /\ wall \in 0..2
    /\ taskDay \in 0..2
    /\ done \in BOOLEAN
    /\ moves \in 0..2

\* Civil-day boundary passes.
Clock ==
    /\ wall<2
    /\ wall' = (wall+1)
    /\ UNCHANGED <<day, taskDay, done, moves>>

\* User completes task.
Complete ==
    /\ ~done
    /\ done' = (TRUE)
    /\ UNCHANGED <<day, wall, taskDay, moves>>

\* Carryover.processDue uses stored due day, then schedules next local day in same planner transaction.
Process ==
    /\ day<wall
    /\ day' = (day+1)
    /\ taskDay' = (IF ~done /\ taskDay=day THEN day+1 ELSE taskDay)
    /\ moves' = (IF ~done /\ taskDay=day THEN moves+1 ELSE moves)
    /\ UNCHANGED <<wall, done>>

Next == Clock \/ Complete \/ Process
Spec == Init /\ [][Next]_vars

NeverMoveTwicePerDay == moves<=day
UnfinishedFollows == ~done => taskDay=day
====
