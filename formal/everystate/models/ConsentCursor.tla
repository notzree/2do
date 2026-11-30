---- MODULE ConsentCursor ----
EXTENDS Naturals, FiniteSets
\* OAuth PKCE pending state is single-use; grant generation changes on consent. Disconnect survives a crash during cleanup.
VARIABLES phase, generation, callback, claimed, cleanupArmed
vars == <<phase, generation, callback, claimed, cleanupArmed>>

Init ==
    /\ phase = "off"
    /\ generation = 0
    /\ callback = FALSE
    /\ claimed = FALSE
    /\ cleanupArmed = FALSE

TypeOK ==
    /\ phase \in {"off", "pending", "connected", "closing"}
    /\ generation \in 0..2
    /\ callback \in BOOLEAN
    /\ claimed \in BOOLEAN
    /\ cleanupArmed \in BOOLEAN

\* begin stores one pending state and verifier.
Begin ==
    /\ phase="off" /\ generation<2
    /\ phase' = ("pending")
    /\ callback' = (TRUE)
    /\ UNCHANGED <<generation, claimed, cleanupArmed>>

\* complete consumes pending before the exchange; durable grant and initial sync alarm.
Complete ==
    /\ phase="pending" /\ callback
    /\ phase' = ("connected")
    /\ generation' = (generation+1)
    /\ callback' = (FALSE)
    /\ UNCHANGED <<claimed, cleanupArmed>>

\* GmailDirectory.claim idempotently sets owner.
MailboxClaim ==
    /\ phase="connected"
    /\ claimed' = (TRUE)
    /\ UNCHANGED <<phase, generation, callback, cleanupArmed>>

\* closeConnection atomically sets closing and cleanup alarm.
Disconnect ==
    /\ phase="connected"
    /\ phase' = ("closing")
    /\ cleanupArmed' = (TRUE)
    /\ UNCHANGED <<generation, callback, claimed>>

\* finishDisconnect releases owner and clears storage.
FinishCleanup ==
    /\ phase="closing"
    /\ phase' = ("off")
    /\ claimed' = (FALSE)
    /\ cleanupArmed' = (FALSE)
    /\ UNCHANGED <<generation, callback>>

\* Expired pending state cannot complete.
Expire ==
    /\ phase="pending"
    /\ phase' = ("off")
    /\ callback' = (FALSE)
    /\ UNCHANGED <<generation, claimed, cleanupArmed>>

Next == Begin \/ Complete \/ MailboxClaim \/ Disconnect \/ FinishCleanup \/ Expire
Spec == Init /\ [][Next]_vars

CleanupRecoverable == phase="closing" => cleanupArmed
SingleUse == phase="connected" => ~callback
CleanupReleases == phase="off" => ~claimed
====
