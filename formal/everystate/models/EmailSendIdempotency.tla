---- MODULE EmailSendIdempotency ----
EXTENDS Naturals, FiniteSets
\* Proves at-most-once email transmission across DO alarm retries, lost HTTP responses
\* after Gmail already accepted the message, stale thread arrivals, and grant revocation.
VARIABLES opState, attempts, gmailSentCount, threadChanged, forceOverride, grantActive, sentWhileStaleUnforced
vars == <<opState, attempts, gmailSentCount, threadChanged, forceOverride, grantActive, sentWhileStaleUnforced>>

Init ==
    /\ opState = "queued"
    /\ attempts = 0
    /\ gmailSentCount = 0
    /\ threadChanged = FALSE
    /\ forceOverride = FALSE
    /\ grantActive = TRUE
    /\ sentWhileStaleUnforced = FALSE

TypeOK ==
    /\ opState \in {"queued", "sending", "sent", "stale_thread", "failed"}
    /\ attempts \in 0..3
    /\ gmailSentCount \in 0..2
    /\ threadChanged \in BOOLEAN
    /\ forceOverride \in BOOLEAN
    /\ grantActive \in BOOLEAN
    /\ sentWhileStaleUnforced \in BOOLEAN

\* External thread receives a newer reply from another participant.
NewReplyArrives ==
    /\ ~threadChanged
    /\ threadChanged' = TRUE
    /\ UNCHANGED <<opState, attempts, gmailSentCount, forceOverride, grantActive, sentWhileStaleUnforced>>

\* User revokes Gmail grant or turns off send capability.
RevokeGrant ==
    /\ grantActive
    /\ grantActive' = FALSE
    /\ UNCHANGED <<opState, attempts, gmailSentCount, threadChanged, forceOverride, sentWhileStaleUnforced>>

\* ProcessOne guard 1: revoked grant or capability fails closed before calling Gmail.
FailRevoked ==
    /\ opState \in {"queued", "sending"}
    /\ ~grantActive
    /\ opState' = "failed"
    /\ UNCHANGED <<attempts, gmailSentCount, threadChanged, forceOverride, grantActive, sentWhileStaleUnforced>>

\* ProcessOne guard 2: on retry (attempts > 0), reconcile Gmail Sent folder via rfc822msgid.
\* If Gmail already accepted the prior send, settle as sent without calling messages.send again.
ReconcileAlreadySent ==
    /\ opState \in {"queued", "sending"}
    /\ grantActive
    /\ attempts > 0
    /\ gmailSentCount = 1
    /\ opState' = "sent"
    /\ UNCHANGED <<attempts, gmailSentCount, threadChanged, forceOverride, grantActive, sentWhileStaleUnforced>>

\* ProcessOne guard 3: thread changed and user has not forced override -> pause as stale_thread.
PauseStaleThread ==
    /\ opState \in {"queued", "sending"}
    /\ grantActive
    /\ ~(attempts > 0 /\ gmailSentCount = 1)
    /\ threadChanged
    /\ ~forceOverride
    /\ opState' = "stale_thread"
    /\ UNCHANGED <<attempts, gmailSentCount, threadChanged, forceOverride, grantActive, sentWhileStaleUnforced>>

\* User reviews stale thread warning and explicitly chooses "Send anyway".
UserForcesOverride ==
    /\ opState = "stale_thread"
    /\ ~forceOverride
    /\ opState' = "queued"
    /\ forceOverride' = TRUE
    /\ UNCHANGED <<attempts, gmailSentCount, threadChanged, grantActive, sentWhileStaleUnforced>>

\* Happy-path send: durable pre-call checkpoint + Gmail accepts and returns message ID.
SendSuccess ==
    /\ opState \in {"queued", "sending"}
    /\ grantActive
    /\ attempts < 3
    /\ ~(attempts > 0 /\ gmailSentCount = 1)
    /\ (~threadChanged \/ forceOverride)
    /\ opState' = "sent"
    /\ attempts' = attempts + 1
    /\ gmailSentCount' = gmailSentCount + 1
    /\ sentWhileStaleUnforced' = (threadChanged /\ ~forceOverride)
    /\ UNCHANGED <<threadChanged, forceOverride, grantActive>>

\* Lost response: Gmail accepted the send (gmailSentCount' = 1), but Worker timed out before receiving reply.
\* Durable checkpoint incremented attempts so retry MUST run ReconcileAlreadySent first.
SendLostResponse ==
    /\ opState \in {"queued", "sending"}
    /\ grantActive
    /\ attempts < 3
    /\ gmailSentCount = 0
    /\ (~threadChanged \/ forceOverride)
    /\ opState' = "queued"
    /\ attempts' = attempts + 1
    /\ gmailSentCount' = gmailSentCount + 1
    /\ sentWhileStaleUnforced' = (threadChanged /\ ~forceOverride)
    /\ UNCHANGED <<threadChanged, forceOverride, grantActive>>

\* Transient failure before Gmail accepted: retry later.
SendTransientError ==
    /\ opState \in {"queued", "sending"}
    /\ grantActive
    /\ attempts < 3
    /\ gmailSentCount = 0
    /\ (~threadChanged \/ forceOverride)
    /\ opState' = IF attempts + 1 = 3 THEN "failed" ELSE "queued"
    /\ attempts' = attempts + 1
    /\ UNCHANGED <<gmailSentCount, threadChanged, forceOverride, grantActive, sentWhileStaleUnforced>>

Next ==
    \/ NewReplyArrives
    \/ RevokeGrant
    \/ FailRevoked
    \/ ReconcileAlreadySent
    \/ PauseStaleThread
    \/ UserForcesOverride
    \/ SendSuccess
    \/ SendLostResponse
    \/ SendTransientError

Spec == Init /\ [][Next]_vars

AtMostOnceSend == gmailSentCount <= 1
StaleNeverSendsUnforced == ~sentWhileStaleUnforced
====
