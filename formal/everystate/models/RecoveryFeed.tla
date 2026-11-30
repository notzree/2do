---- MODULE RecoveryFeed ----
EXTENDS Naturals, FiniteSets
\* A paginated recovery refresh preserves the last complete data until commit; scope removal deletes snapshots and partial scans.
VARIABLES scope, scan, prior, fresh, again
vars == <<scope, scan, prior, fresh, again>>

Init ==
    /\ scope = TRUE
    /\ scan = "idle"
    /\ prior = TRUE
    /\ fresh = FALSE
    /\ again = FALSE

TypeOK ==
    /\ scope \in BOOLEAN
    /\ scan \in {"idle", "partial", "done"}
    /\ prior \in BOOLEAN
    /\ fresh \in BOOLEAN
    /\ again \in BOOLEAN

\* RecoveryStore.sync stores partial scan with nextPageToken.
Page ==
    /\ scope /\ scan="idle"
    /\ scan' = ("partial")
    /\ UNCHANGED <<scope, prior, fresh, again>>

\* Transient error sets metric retry clock and retains old data.
Retry ==
    /\ scope /\ scan="partial"
    /\ again' = (TRUE)
    /\ UNCHANGED <<scope, scan, prior, fresh>>

\* Final page replaces metric window in transactionSync.
Publish ==
    /\ scope /\ scan="partial"
    /\ scan' = ("done")
    /\ fresh' = (TRUE)
    /\ prior' = (FALSE)
    /\ UNCHANGED <<scope, again>>

\* Removing scope clears stored readings and cursors.
Restrict ==
    /\ scope
    /\ scope' = (FALSE)
    /\ fresh' = (FALSE)
    /\ prior' = (FALSE)
    /\ scan' = ("idle")
    /\ UNCHANGED <<again>>

Next == Page \/ Retry \/ Publish \/ Restrict
Spec == Init /\ [][Next]_vars

PartialPreservesPublished == scan="partial" => prior
RevocationClears == ~scope => (~prior /\ ~fresh)
====
