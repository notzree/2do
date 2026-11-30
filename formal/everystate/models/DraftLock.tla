---- MODULE DraftLock ----
EXTENDS Naturals, FiniteSets
\* Two tabs competing for a recoverable journal key. Browser locks release on crash; an unsaved edit is already checkpointed.
VARIABLES holder, draft, restored, ignored
vars == <<holder, draft, restored, ignored>>

Init ==
    /\ holder = 0
    /\ draft = FALSE
    /\ restored = FALSE
    /\ ignored = FALSE

TypeOK ==
    /\ holder \in 0..2
    /\ draft \in BOOLEAN
    /\ restored \in BOOLEAN
    /\ ignored \in BOOLEAN

\* openNotebookDraft/claim requests an exclusive Web Lock.
AcquireA ==
    /\ holder=0
    /\ holder' = (1)
    /\ UNCHANGED <<draft, restored, ignored>>

\* A different tab acquires only an available key.
AcquireB ==
    /\ holder=0
    /\ holder' = (2)
    /\ restored' = (draft)
    /\ UNCHANGED <<draft, ignored>>

\* ifAvailable retry skips the live tab and can allocate a different journal.
BusyKey ==
    /\ holder=1
    /\ ignored' = (TRUE)
    /\ UNCHANGED <<holder, draft, restored>>

\* NotebookDraft.save persists acknowledged local checkpoint.
Checkpoint ==
    /\ holder=1
    /\ draft' = (TRUE)
    /\ UNCHANGED <<holder, restored, ignored>>

\* Document ends, releasing the lock independently of journal contents.
Crash ==
    /\ holder#0
    /\ holder' = (0)
    /\ UNCHANGED <<draft, restored, ignored>>

\* Clear only after successful save or explicit discard.
Clear ==
    /\ holder#0
    /\ draft' = (FALSE)
    /\ restored' = (FALSE)
    /\ UNCHANGED <<holder, ignored>>

Next == AcquireA \/ AcquireB \/ BusyKey \/ Checkpoint \/ Crash \/ Clear
Spec == Init /\ [][Next]_vars

RestoredWasPersisted == restored => draft
====
