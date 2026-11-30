---- MODULE ClassificationDeadline ----
EXTENDS Naturals
\* One attempt, an uncooperative provider, optional crash and lease recovery.
\* Repair the queue on timeout even when aborting transport never settles it.
VARIABLES state, clock, waiting, arrived, wrote, stale
vars == <<state,clock,waiting,arrived,wrote,stale>>
Legacy == FALSE
Init == /\ state="leased" /\ clock=0 /\ waiting=TRUE /\ arrived=FALSE /\ wrote=FALSE /\ stale=FALSE
TypeOK == /\ state \in {"leased","retry","saved","reclaimed"} /\ clock \in 0..2
          /\ waiting \in BOOLEAN /\ arrived \in BOOLEAN /\ wrote \in BOOLEAN /\ stale \in BOOLEAN
Tick == /\ clock<2 /\ clock'=clock+1 /\ UNCHANGED <<state,waiting,arrived,wrote,stale>>
Deadline == /\ ~Legacy /\ clock>=1 /\ waiting /\ state="leased"
            /\ state'="retry" /\ waiting'=FALSE /\ UNCHANGED <<clock,arrived,wrote,stale>>
\* A crash drops local waiters. An expired lease becomes a fresh attempt.
Crash == /\ waiting /\ state="leased" /\ waiting'=FALSE /\ UNCHANGED <<state,clock,arrived,wrote,stale>>
Reclaim == /\ ~waiting /\ state="leased" /\ clock=2
           /\ state'="reclaimed" /\ UNCHANGED <<clock,waiting,arrived,wrote,stale>>
\* Result continuation is one-shot. No direct DB write from the provider promise.
Reply == /\ ~arrived /\ arrived'=TRUE /\ waiting'=FALSE
         /\ state'=IF waiting THEN "saved" ELSE state
         /\ wrote'=(wrote \/ waiting) /\ stale'=(~waiting /\ state'="saved")
         /\ UNCHANGED clock
Next == Tick \/ Deadline \/ Crash \/ Reclaim \/ Reply
\* Time advances and due actions execute. Neither provider completion nor crashes are fair.
Spec == Init /\ [][Next]_vars /\ WF_vars(Tick) /\ WF_vars(Deadline) /\ WF_vars(Reclaim)
LocalWaitTerminates == <> (~waiting)
NoLateEffect == ~stale /\ (wrote => state="saved")
====
