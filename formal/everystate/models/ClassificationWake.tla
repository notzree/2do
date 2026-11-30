---- MODULE ClassificationWake ----
EXTENDS Naturals
\* Times are buckets relative to an ordinary summary read. Active includes a
\* lease or backoff whose stored due is still in the future. Observation window
\* is one rate-limit interval; an imminent platform retry must be respected.
VARIABLES due, alarm, reads, checks, shared, settled, reconciled
vars == <<due,alarm,reads,checks,shared,settled,reconciled>>
Legacy == FALSE
Init == /\ due \in {"none","future","overdue"}
        /\ alarm \in {"none","near","retry","far"} /\ shared \in BOOLEAN
        /\ reads=0 /\ checks=0 /\ settled=FALSE /\ reconciled=FALSE
TypeOK == /\ due \in {"none","future","overdue"} /\ alarm \in {"none","near","retry","far"}
          /\ reads \in 0..2 /\ checks \in 0..1 /\ shared \in BOOLEAN /\ settled \in BOOLEAN /\ reconciled \in BOOLEAN
Read == /\ reads<2 /\ reads'=reads+1
        /\ LET inspect == ~Legacy /\ due="overdue" /\ checks=0
           IN /\ checks'=IF inspect THEN 1 ELSE checks
              /\ alarm'=IF inspect /\ alarm#"retry" THEN "near" ELSE alarm
        /\ UNCHANGED <<due,shared,settled,reconciled>>
\* An unchanged deadline on cold start or an unrelated committed write:
\* preserve an imminent retry; move a distant wake forward for overdue work.
Reconcile == /\ ~reconciled /\ reconciled'=TRUE
             /\ alarm'=CASE due="overdue" -> IF alarm="retry" THEN "retry" ELSE "near"
                         [] due="none" -> IF shared THEN "far" ELSE "none"
                         [] OTHER -> IF alarm="none" THEN "far" ELSE alarm
             /\ UNCHANGED <<due,reads,checks,shared,settled>>
Deliver == /\ alarm \in {"near","retry"} /\ due="overdue"
           /\ due'="none" /\ settled'=TRUE /\ alarm'=IF shared THEN "far" ELSE "none"
           /\ UNCHANGED <<reads,checks,shared,reconciled>>
Next == Read \/ Reconcile \/ Deliver
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
ObservedOverdueHasWake == reads>0 /\ due="overdue" => alarm \in {"near","retry"}
ReconciledOverdueHasWake == reconciled /\ due="overdue" => alarm \in {"near","retry"}
RetryPreserved == [][(alarm="retry" /\ due="overdue" /\ (Read \/ Reconcile)) => alarm'="retry"]_vars
IdleReadIsFree == due#"overdue" /\ ~settled => checks=0
RestoresSharedWake == settled => (shared = (alarm="far"))
====
