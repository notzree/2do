---- MODULE ClassificationProjection ----
EXTENDS Naturals
\* One winning candidate, one replacement task, a reinstall and one manual edit.
\* generation represents the opaque enqueue token; retry attempts are covered by LeaseSettlement.
VARIABLES gen, epoch, replyGen, replyEpoch, job, manual, origin, extract, stale
vars == <<gen,epoch,replyGen,replyEpoch,job,manual,origin,extract,stale>>
Init == /\ gen=0 /\ epoch=0 /\ replyGen=2 /\ replyEpoch=2 /\ job="due"
        /\ manual=FALSE /\ origin="none" /\ extract=FALSE /\ stale=FALSE
TypeOK == /\ gen \in 0..1 /\ epoch \in 0..1 /\ replyGen \in 0..2 /\ replyEpoch \in 0..2
          /\ job \in {"due","leased","idle"} /\ origin \in {"none","manual","auto"}
          /\ manual \in BOOLEAN /\ extract \in BOOLEAN /\ stale \in BOOLEAN
Claim == /\ job="due" /\ replyGen=2 /\ job'="leased" /\ replyGen'=gen /\ replyEpoch'=epoch
         /\ UNCHANGED <<gen,epoch,manual,origin,extract,stale>>
\* Rename, kind change, or deleting and recreating the same identity supersedes the reply.
Replace == /\ gen=0 /\ gen'=1 /\ job'="due" /\ origin'=IF manual THEN "manual" ELSE "none"
           /\ extract'=FALSE /\ UNCHANGED <<epoch,replyGen,replyEpoch,manual,stale>>
Rotate == /\ epoch=0 /\ epoch'=1 /\ UNCHANGED <<gen,replyGen,replyEpoch,job,manual,origin,extract,stale>>
Reject == /\ ~manual /\ manual'=TRUE /\ origin'="manual" /\ extract'=FALSE
          /\ UNCHANGED <<gen,epoch,replyGen,replyEpoch,job,stale>>
\* finish(token,attempt), subtype changes, result and any extraction job commit atomically.
Settle(match) == /\ replyGen#2 /\ replyGen'=2 /\ replyEpoch'=2
                 /\ LET owns == gen=replyGen /\ job="leased"
                        valid == owns /\ epoch=replyEpoch
                        apply == valid /\ ~manual
                    IN /\ job'=IF owns THEN IF valid THEN "idle" ELSE "due" ELSE job
                       /\ origin'=IF apply THEN IF match THEN "auto" ELSE "none" ELSE origin
                       /\ extract'=IF apply THEN match ELSE extract
                       /\ stale'=(apply /\ (gen#replyGen \/ epoch#replyEpoch))
                 /\ UNCHANGED <<gen,epoch,manual>>
Next == Claim \/ Replace \/ Rotate \/ Reject \/ (\E m \in BOOLEAN: Settle(m))
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
ManualSurvives == manual => origin="manual"
FreshProjection == ~stale
ExtractionHasSubtype == extract => origin="auto"
EventuallySettled == <> (job="idle" /\ replyGen=2)
====
