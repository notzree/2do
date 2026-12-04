---- MODULE EmailThreadAmendment ----
EXTENDS Naturals, FiniteSets
\* Concurrent arrival of a follow-up correction email (Message 2) in the same thread
\* while the user decides on Message 1's proposal.
\* Models MailAttention.receive supersession of pending proposals and revision-checked
\* amendment of applied tasks.
VARIABLES msg1State, taskCount, taskRevision, msg2State, duplicateTaskCreated
vars == <<msg1State, taskCount, taskRevision, msg2State, duplicateTaskCreated>>

Init ==
    /\ msg1State = "pending"
    /\ taskCount = 0
    /\ taskRevision = 0
    /\ msg2State = "idle"
    /\ duplicateTaskCreated = FALSE

TypeOK ==
    /\ msg1State \in {"pending", "applied", "rejected", "stale"}
    /\ taskCount \in 0..2
    /\ taskRevision \in 0..3
    /\ msg2State \in {"idle", "pending_create", "pending_amend", "applied", "skipped"}
    /\ duplicateTaskCreated \in BOOLEAN

\* User approves Message 1 while it is still pending -> creates the task at revision 1.
ApproveMsg1 ==
    /\ msg1State = "pending"
    /\ msg1State' = "applied"
    /\ taskCount' = taskCount + 1
    /\ taskRevision' = 1
    /\ UNCHANGED <<msg2State, duplicateTaskCreated>>

\* User rejects Message 1 while it is still pending.
RejectMsg1 ==
    /\ msg1State = "pending"
    /\ msg1State' = "rejected"
    /\ UNCHANGED <<taskCount, taskRevision, msg2State, duplicateTaskCreated>>

\* Message 2 (follow-up correction with prior=msg1) arrives while Message 1 is pending:
\* MailAttention atomically marks msg1 stale and publishes msg2 as replacement create proposal.
Msg2SupersedesPending ==
    /\ msg2State = "idle"
    /\ msg1State = "pending"
    /\ msg1State' = "stale"
    /\ msg2State' = "pending_create"
    /\ UNCHANGED <<taskCount, taskRevision, duplicateTaskCreated>>

\* Message 2 arrives after Message 1 was already applied:
\* MailAttention resolves the created taskId and publishes an updateTask amendment targeting it.
Msg2AmendsApplied ==
    /\ msg2State = "idle"
    /\ msg1State = "applied"
    /\ taskCount = 1
    /\ msg2State' = "pending_amend"
    /\ UNCHANGED <<msg1State, taskCount, taskRevision, duplicateTaskCreated>>

\* Message 2 arrives after Message 1 was rejected: MailAttention respects rejection and skips.
Msg2SkipsRejected ==
    /\ msg2State = "idle"
    /\ msg1State = "rejected"
    /\ msg2State' = "skipped"
    /\ UNCHANGED <<msg1State, taskCount, taskRevision, duplicateTaskCreated>>

\* User approves Message 2's replacement create proposal (only valid when msg1 was marked stale).
ApproveMsg2Create ==
    /\ msg2State = "pending_create"
    /\ msg2State' = "applied"
    /\ taskCount' = taskCount + 1
    /\ taskRevision' = 1
    /\ duplicateTaskCreated' = (taskCount' > 1)
    /\ UNCHANGED <<msg1State>>

\* User approves Message 2's revision-checked amendment on the existing task.
ApproveMsg2Amend ==
    /\ msg2State = "pending_amend"
    /\ taskCount = 1
    /\ taskRevision < 3
    /\ msg2State' = "applied"
    /\ taskRevision' = taskRevision + 1
    /\ UNCHANGED <<msg1State, taskCount, duplicateTaskCreated>>

Next ==
    \/ ApproveMsg1
    \/ RejectMsg1
    \/ Msg2SupersedesPending
    \/ Msg2AmendsApplied
    \/ Msg2SkipsRejected
    \/ ApproveMsg2Create
    \/ ApproveMsg2Amend

Spec == Init /\ [][Next]_vars

NeverDuplicatesTask == ~duplicateTaskCreated /\ taskCount <= 1
====
