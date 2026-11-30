---- MODULE ExtractionProjection ----
EXTENDS Naturals
\* The snapshot covers the task title, plugin install, subtype revision/version and
\* workflow revision. One edit and two attempts suffice to expose stale writes.
VARIABLES phase, revision, attempt, replyRevision, replyAttempt, missing, changedBy, applied
vars == <<phase,revision,attempt,replyRevision,replyAttempt,missing,changedBy,applied>>
Init == /\ phase="due" /\ revision=0 /\ attempt=0 /\ replyRevision=2 /\ replyAttempt=0
        /\ missing=TRUE /\ changedBy="none" /\ applied=FALSE
TypeOK == /\ phase \in {"due","leased","done"} /\ revision \in 0..1 /\ attempt \in 0..2
          /\ replyRevision \in 0..2 /\ replyAttempt \in 0..2 /\ missing \in BOOLEAN /\ applied \in BOOLEAN
          /\ changedBy \in {"none","user","provider"}
Claim == /\ phase="due" /\ attempt<2 /\ attempt'=attempt+1 /\ phase'="leased"
         /\ UNCHANGED <<revision,replyRevision,replyAttempt,missing,changedBy,applied>>
Send == /\ phase="leased" /\ replyRevision=2 /\ replyRevision'=revision /\ replyAttempt'=attempt
        /\ UNCHANGED <<phase,revision,attempt,missing,changedBy,applied>>
Edit == /\ revision=0 /\ revision'=1 /\ missing'=FALSE /\ changedBy'="user"
        /\ UNCHANGED <<phase,attempt,replyRevision,replyAttempt,applied>>
Expire == /\ phase="leased" /\ phase'=IF attempt=2 THEN "done" ELSE "due"
          /\ UNCHANGED <<revision,attempt,replyRevision,replyAttempt,missing,changedBy,applied>>
Settle == /\ replyRevision#2 /\ replyRevision'=2 /\ replyAttempt'=0
          /\ LET owns == phase="leased" /\ attempt=replyAttempt
                 valid == owns /\ replyRevision=revision /\ missing
             IN /\ phase'=IF owns THEN "done" ELSE phase
                /\ applied'=applied \/ valid /\ changedBy'=IF valid THEN "provider" ELSE changedBy
                /\ missing'=missing /\ ~valid
          /\ UNCHANGED <<revision,attempt>>
Next == Claim \/ Send \/ Edit \/ Expire \/ Settle
Spec == Init /\ [][Next]_vars
UserFieldsSurvive == revision=1 => changedBy="user"
CommitRequiresValue == changedBy="provider" => applied /\ ~missing
====
