---- MODULE MailWithdrawal ----
EXTENDS Naturals, FiniteSets
\* A previously approved Gmail create proposal, a manual task deletion, and a later withdrawal of the same commitment.
VARIABLES item, task, command, withdrawn
vars == <<item, task, command, withdrawn>>

Init ==
    /\ item = "absent"
    /\ task = FALSE
    /\ command = "none"
    /\ withdrawn = FALSE

TypeOK ==
    /\ item \in {"absent", "pending", "applied"}
    /\ task \in BOOLEAN
    /\ command \in {"none", "complete", "create", "notify"}
    /\ withdrawn \in BOOLEAN

\* MailAttention.receive builds an initial createTask proposal.
Propose ==
    /\ item="absent"
    /\ item' = ("pending")
    /\ UNCHANGED <<task, command, withdrawn>>

\* AgentInbox.decide applies createTask atomically with acceptance.
Approve ==
    /\ item="pending"
    /\ item' = ("applied")
    /\ task' = (TRUE)
    /\ UNCHANGED <<command, withdrawn>>

\* Planner.remove deletes the task while agent inbox and Gmail attention history persist.
UserDeletesTask ==
    /\ task /\ ~withdrawn
    /\ task' = (FALSE)
    /\ UNCHANGED <<item, command, withdrawn>>

\* receive: a withdrawal targets a live task or publishes an informational notification.
Withdraw ==
    /\ item="applied" /\ ~withdrawn
    /\ withdrawn' = (TRUE)
    /\ command' = (IF task THEN "complete" ELSE "notify")
    /\ UNCHANGED <<item, task>>

Next == Propose \/ Approve \/ UserDeletesTask \/ Withdraw
Spec == Init /\ [][Next]_vars

WithdrawalNeverCreates == withdrawn => command#"create"
====
