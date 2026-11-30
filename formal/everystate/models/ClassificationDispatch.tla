---- MODULE ClassificationDispatch ----
EXTENDS Naturals, FiniteSets
\* Two execution slots, three due jobs in stable order. Jobs 2 and 3 are healthy.
\* Each fault is permanent for this observation window. "held" deliberately
\* allows job 1 to remain in flight even while its siblings make progress.
VARIABLES fault, phase, started, lost
vars == <<fault, phase, started, lost>>
Jobs == 1..3
States == {"due", "leased", "sent", "answered", "saved", "retry"}
Legacy == FALSE
Init == /\ fault \in {"held", "prepare", "write", "ok"}
        /\ phase = [i \in Jobs |-> "due"] /\ started = FALSE /\ lost = FALSE
TypeOK == /\ phase \in [Jobs -> States] /\ started \in BOOLEAN /\ lost \in BOOLEAN
          /\ fault \in {"held", "prepare", "write", "ok"}
\* Legacy decoded both task documents in the transaction that leased them.
Claim == /\ ~started /\ ~(Legacy /\ fault = "prepare")
         /\ phase' = [i \in Jobs |-> IF i <= 2 THEN "leased" ELSE "due"]
         /\ started' = TRUE /\ UNCHANGED <<fault, lost>>
Prepare(i) == /\ phase[i] = "leased"
              /\ phase' = [phase EXCEPT ![i] = IF i=1 /\ fault="prepare" THEN "retry" ELSE "sent"]
              /\ UNCHANGED <<started, fault, lost>>
Answer(i) == /\ phase[i]="sent" /\ ~(i=1 /\ fault="held")
             /\ phase' = [phase EXCEPT ![i]="answered"]
             /\ UNCHANGED <<started, fault, lost>>
Settle(i) == /\ ~Legacy /\ phase[i]="answered"
             /\ phase' = [phase EXCEPT ![i]=IF i=1 /\ fault="write" THEN "retry" ELSE "saved"]
             /\ UNCHANGED <<started, fault, lost>>
\* Old batch barrier and common transaction. A deterministic bad subtype write
\* rolls back the healthy sibling too; abstract lease recovery as retry here.
Batch == /\ Legacy /\ phase[1]="answered" /\ phase[2]="answered"
         /\ phase' = [phase EXCEPT ![1]=IF fault="write" THEN "retry" ELSE "saved",
                                   ![2]=IF fault="write" THEN "retry" ELSE "saved"]
         /\ lost' = (fault="write") /\ UNCHANGED <<started, fault>>
Refill == /\ phase[3]="due" /\ (\E i \in 1..2: phase[i] \in {"saved","retry"})
          /\ phase' = [phase EXCEPT ![3]="leased"] /\ UNCHANGED <<started, fault, lost>>
LastBatch == /\ Legacy /\ phase[3]="answered"
             /\ phase'=[phase EXCEPT ![3]="saved"] /\ UNCHANGED <<started,fault,lost>>
Next == Claim \/ Batch \/ Refill \/ LastBatch \/ (\E i \in Jobs: Prepare(i) \/ Answer(i) \/ Settle(i))
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
ConcurrencyBound == Cardinality({i \in Jobs: phase[i] \in {"leased","sent","answered"}})<=2
NoSiblingRollback == ~lost
HeldPeerProgress == (fault="held") ~> (phase[2]="saved" /\ phase[3]="saved")
InvalidInputProgress == (fault="prepare") ~> (phase[1]="retry" /\ phase[2]="saved" /\ phase[3]="saved")
====
