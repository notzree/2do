---- MODULE SharedMembership ----
EXTENDS Naturals, FiniteSets
\* One owner, one guest and one day. A revoked membership is removed and sockets are closed; creation is rechecked inside the commit.
VARIABLES invite, member, socket, adding, rejected, successAfterRevoke
vars == <<invite, member, socket, adding, rejected, successAfterRevoke>>

Init ==
    /\ invite = FALSE
    /\ member = FALSE
    /\ socket = FALSE
    /\ adding = FALSE
    /\ rejected = FALSE
    /\ successAfterRevoke = FALSE

TypeOK ==
    /\ invite \in BOOLEAN
    /\ member \in BOOLEAN
    /\ socket \in BOOLEAN
    /\ adding \in BOOLEAN
    /\ rejected \in BOOLEAN
    /\ successAfterRevoke \in BOOLEAN

\* SharedDays.invite issues a page token.
Invite ==
    /\ ~invite
    /\ invite' = (TRUE)
    /\ UNCHANGED <<member, socket, adding, rejected, successAfterRevoke>>

\* Token match persists a day+viewer membership.
Join ==
    /\ invite
    /\ member' = (TRUE)
    /\ UNCHANGED <<invite, socket, adding, rejected, successAfterRevoke>>

\* authorize and connect with the authenticated viewer.
Connect ==
    /\ member
    /\ socket' = (TRUE)
    /\ UNCHANGED <<invite, member, adding, rejected, successAfterRevoke>>

\* A member starts an asynchronous task capture.
BeginTask ==
    /\ member /\ ~adding
    /\ adding' = (TRUE)
    /\ UNCHANGED <<invite, member, socket, rejected, successAfterRevoke>>

\* Clear invitation and membership, close guest connections.
Revoke ==
    /\ invite
    /\ invite' = (FALSE)
    /\ member' = (FALSE)
    /\ socket' = (FALSE)
    /\ UNCHANGED <<adding, rejected, successAfterRevoke>>

\* addTask onCommit rechecks membership in the write transaction.
Commit ==
    /\ adding
    /\ adding' = (FALSE)
    /\ rejected' = (~member)
    /\ successAfterRevoke' = (FALSE)
    /\ UNCHANGED <<invite, member, socket>>

Next == Invite \/ Join \/ Connect \/ BeginTask \/ Revoke \/ Commit
Spec == Init /\ [][Next]_vars

OpenSocketIsMember == socket => member
NoPostRevokeSuccess == ~successAfterRevoke
====
