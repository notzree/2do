---- MODULE InboxDecision ----
EXTENDS Naturals, FiniteSets
\* One proposal and one reviewed resource. User choice/expiry, local retry and asynchronous provider settlement.
VARIABLES state, revision, applied, due
vars == <<state, revision, applied, due>>

Init ==
    /\ state = "pending"
    /\ revision = 0
    /\ applied = 0
    /\ due = TRUE

TypeOK ==
    /\ state \in {"pending", "queued", "applied", "rejected", "stale", "failed"}
    /\ revision \in 0..1
    /\ applied \in 0..1
    /\ due \in BOOLEAN

\* An independent mutation invalidates the preview.
ChangeResource ==
    /\ revision=0
    /\ revision' = (1)
    /\ UNCHANGED <<state, applied, due>>

\* decide replays preview and atomically applies only on matching changes.
ApproveLocal ==
    /\ state="pending" /\ revision=0
    /\ state' = ("applied")
    /\ applied' = (1)
    /\ due' = (FALSE)
    /\ UNCHANGED <<revision>>

\* Device/connector operation enters dispatch queue.
ApproveProvider ==
    /\ state="pending" /\ revision=0
    /\ state' = ("queued")
    /\ UNCHANGED <<revision, applied, due>>

\* settleProvider updates only queued rows.
Settle ==
    /\ state="queued"
    /\ state' = ("applied")
    /\ applied' = (1)
    /\ due' = (FALSE)
    /\ UNCHANGED <<revision>>

\* decide rejects pending; local task unaffected.
Reject ==
    /\ state="pending"
    /\ state' = ("rejected")
    /\ due' = (FALSE)
    /\ UNCHANGED <<revision, applied>>

\* processDue marks pending expired proposal stale.
Expire ==
    /\ state="pending"
    /\ state' = ("stale")
    /\ due' = (FALSE)
    /\ UNCHANGED <<revision, applied>>

\* Bounded queued delivery retries eventually fail.
Exhaust ==
    /\ state="queued"
    /\ state' = ("failed")
    /\ due' = (FALSE)
    /\ UNCHANGED <<revision, applied>>

Next == ChangeResource \/ ApproveLocal \/ ApproveProvider \/ Settle \/ Reject \/ Expire \/ Exhaust
Spec == Init /\ [][Next]_vars

OnlyApprovedApplies == applied=1 => state="applied"
NoRejectedWork == state \in {"rejected","failed","stale"} => ~due
====
