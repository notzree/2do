---- MODULE LeaseSettlement ----
EXTENDS Naturals, FiniteSets
\* Two generations and up to three provider attempts. Old replies are independent of newer attempts.
VARIABLES gen, attempt, held, replyGen, replyAttempt, applied, bad
vars == <<gen, attempt, held, replyGen, replyAttempt, applied, bad>>

Init ==
    /\ gen = 0
    /\ attempt = 0
    /\ held = "idle"
    /\ replyGen = 0
    /\ replyAttempt = 0
    /\ applied = FALSE
    /\ bad = FALSE

TypeOK ==
    /\ gen \in 0..1
    /\ attempt \in 0..3
    /\ held \in {"idle", "sent", "done", "failed"}
    /\ replyGen \in 0..1
    /\ replyAttempt \in 0..3
    /\ applied \in BOOLEAN
    /\ bad \in BOOLEAN

\* classification / extraction / plugin-effect claim records lease attempt and due time.
Claim ==
    /\ held="idle" /\ attempt<3
    /\ attempt' = (attempt+1)
    /\ held' = ("sent")
    /\ UNCHANGED <<gen, replyGen, replyAttempt, applied, bad>>

\* Model one external request in flight; its token/attempt survives a queue rewrite.
CaptureReply ==
    /\ held="sent"
    /\ replyGen' = (gen)
    /\ replyAttempt' = (attempt)
    /\ UNCHANGED <<gen, attempt, held, applied, bad>>

\* New title, install epoch, or workflow revision fences previous claims.
RenameOrRotateEpoch ==
    /\ gen=0
    /\ gen' = (1)
    /\ attempt' = (0)
    /\ held' = ("idle")
    /\ applied' = (FALSE)
    /\ UNCHANGED <<replyGen, replyAttempt, bad>>

\* Lease expired or provider failed; next claim increments attempt.
ExpireOrRetry ==
    /\ held="sent"
    /\ held' = (IF attempt=3 THEN "failed" ELSE "idle")
    /\ UNCHANGED <<gen, attempt, replyGen, replyAttempt, applied, bad>>

\* finish/settle guards the stored job and current object identity before applying.
Settle ==
    /\ held="sent" /\ replyGen=gen /\ replyAttempt=attempt
    /\ held' = ("done")
    /\ applied' = (TRUE)
    /\ bad' = ((replyGen#gen \/ replyAttempt#attempt))
    /\ UNCHANGED <<gen, attempt, replyGen, replyAttempt>>

Next == Claim \/ CaptureReply \/ RenameOrRotateEpoch \/ ExpireOrRetry \/ Settle
Spec == Init /\ [][Next]_vars

NoStaleCommit == ~bad
AppliedIsTerminal == applied => held="done"
====
