---- MODULE ChatDirectory ----
EXTENDS Naturals, FiniteSets
\* One side chat and one stable branch id. Archiving changes the active directory while preserving the record and its history.
VARIABLES exists, archived, branch, history
vars == <<exists, archived, branch, history>>

Init ==
    /\ exists = FALSE
    /\ archived = FALSE
    /\ branch = FALSE
    /\ history = FALSE

TypeOK ==
    /\ exists \in BOOLEAN
    /\ archived \in BOOLEAN
    /\ branch \in BOOLEAN
    /\ history \in BOOLEAN

\* AgentsWorkspace.branch ensures source message then inserts stable side-chat identity.
CreateBranch ==
    /\ ~exists
    /\ exists' = (TRUE)
    /\ branch' = (TRUE)
    /\ UNCHANGED <<archived, history>>

\* History indexing records visible messages for the chat.
Project ==
    /\ exists
    /\ history' = (TRUE)
    /\ UNCHANGED <<exists, archived, branch>>

\* Chat route sets archivedAt on the side-chat.
Archive ==
    /\ exists
    /\ archived' = (TRUE)
    /\ UNCHANGED <<exists, branch, history>>

\* Chat route clears archivedAt.
Unarchive ==
    /\ exists
    /\ archived' = (FALSE)
    /\ UNCHANGED <<exists, branch, history>>

\* Read the existing branch by id.
Reopen ==
    /\ exists
    /\ branch' = (branch)
    /\ UNCHANGED <<exists, archived, history>>

Next == CreateBranch \/ Project \/ Archive \/ Unarchive \/ Reopen
Spec == Init /\ [][Next]_vars

ArchivedKeepsChat == archived => exists
HistoryHasOwner == history => exists
====
