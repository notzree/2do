---- MODULE CommandBuffer ----
EXTENDS Naturals, FiniteSets
\* One workflow form, one stable command on unchanged retry. Changing fields creates a different command ID. Stale server revisions reject submission.
VARIABLES open, key, body, committed, receiptKey, receiptBody, stale
vars == <<open, key, body, committed, receiptKey, receiptBody, stale>>

Init ==
    /\ open = FALSE
    /\ key = 0
    /\ body = 0
    /\ committed = FALSE
    /\ receiptKey = 0
    /\ receiptBody = 0
    /\ stale = FALSE

TypeOK ==
    /\ open \in BOOLEAN
    /\ key \in 0..1
    /\ body \in 0..1
    /\ committed \in BOOLEAN
    /\ receiptKey \in 0..1
    /\ receiptBody \in 0..1
    /\ stale \in BOOLEAN

\* openDraft snapshots action/revisions and command ID.
Open ==
    /\ ~open
    /\ open' = (TRUE)
    /\ UNCHANGED <<key, body, committed, receiptKey, receiptBody, stale>>

\* edit generates a new commandId and updates draft input.
Edit ==
    /\ open /\ key=0
    /\ key' = (1)
    /\ body' = (1)
    /\ UNCHANGED <<open, committed, receiptKey, receiptBody, stale>>

\* Workflow transaction validates revisions then records receipt and transition atomically.
Submit ==
    /\ open /\ ~stale /\ ~committed
    /\ committed' = (TRUE)
    /\ receiptKey' = (key)
    /\ receiptBody' = (body)
    /\ UNCHANGED <<open, key, body, stale>>

\* Revision change marks draft stale.
OtherWrite ==
    /\ open
    /\ stale' = (TRUE)
    /\ UNCHANGED <<open, key, body, committed, receiptKey, receiptBody>>

\* Unchanged retry is served from the signature-matched receipt.
Replay ==
    /\ committed /\ key=receiptKey
    /\ open' = (FALSE)
    /\ UNCHANGED <<key, body, committed, receiptKey, receiptBody, stale>>

Next == Open \/ Edit \/ Submit \/ OtherWrite \/ Replay
Spec == Init /\ [][Next]_vars

SameKeySameMeaning == (committed /\ key=receiptKey) => body=receiptBody
====
