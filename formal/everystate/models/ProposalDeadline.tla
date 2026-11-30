---- MODULE ProposalDeadline ----
EXTENDS Naturals, FiniteSets
\* Proposal expiry is checked independently of the timer that marks it stale. One bound conversation and one requested revision.
VARIABLES state, expired, late
vars == <<state, expired, late>>

Init ==
    /\ state = "pending"
    /\ expired = FALSE
    /\ late = FALSE

TypeOK ==
    /\ state \in {"pending", "revised", "approved", "stale"}
    /\ expired \in BOOLEAN
    /\ late \in BOOLEAN

\* Wall clock crosses expiresAt; scheduler has not necessarily dispatched the alarm.
Clock ==
    /\ ~expired
    /\ expired' = (TRUE)
    /\ UNCHANGED <<state, late>>

\* AgentInbox.processDue expires pending proposal.
Alarm ==
    /\ state="pending" /\ expired
    /\ state' = ("stale")
    /\ UNCHANGED <<expired, late>>

\* decide approve checks expiresAt before applying.
Approve ==
    /\ state="pending" /\ ~expired
    /\ state' = ("approved")
    /\ UNCHANGED <<expired, late>>

\* The pending revise path checks expiry before committing a new revision request.
Revise ==
    /\ state="pending" /\ ~expired
    /\ state' = ("revised")
    /\ late' = (expired)
    /\ UNCHANGED <<expired>>

Next == Clock \/ Alarm \/ Approve \/ Revise
Spec == Init /\ [][Next]_vars

ExpiredProposalCannotBeRevised == ~late
====
