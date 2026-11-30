---- MODULE AdmissionJournal ----
EXTENDS Naturals, FiniteSets
\* Durable server admission precedes delivery of its receipt to the originating browser. Two physical submissions, one unchanged user intent.
VARIABLES sent, accepted, key, first, reloaded, journal
vars == <<sent, accepted, key, first, reloaded, journal>>

Init ==
    /\ sent = 0
    /\ accepted = 0
    /\ key = 0
    /\ first = "empty"
    /\ reloaded = FALSE
    /\ journal = FALSE

TypeOK ==
    /\ sent \in 0..2
    /\ accepted \in 0..2
    /\ key \in 0..1
    /\ first \in {"empty", "accepted", "reported"}
    /\ reloaded \in BOOLEAN
    /\ journal \in BOOLEAN

\* prepareAdmission writes the immutable key, payload and scope before sending.
FirstSend ==
    /\ sent=0
    /\ sent' = (1)
    /\ journal' = TRUE
    /\ UNCHANGED <<accepted, key, first, reloaded>>

\* WorkspaceDelivery.admit and Flue accept that key.
Admit ==
    /\ sent=1 /\ first="empty"
    /\ first' = ("accepted")
    /\ accepted' = (1)
    /\ UNCHANGED <<sent, key, reloaded, journal>>

\* An accepted receipt hands the write-ahead entry to the device delivery journal.
ReceiveReceipt ==
    /\ first="accepted" /\ ~reloaded
    /\ first' = ("reported")
    /\ journal' = (TRUE)
    /\ UNCHANGED <<sent, accepted, key, reloaded>>

\* A reload may lose the response, but the scoped sessionStorage journal survives.
LoseReceiptAndReload ==
    /\ first="accepted" /\ ~reloaded
    /\ reloaded' = (TRUE)
    /\ key' = (IF journal THEN key ELSE 1)
    /\ UNCHANGED <<sent, accepted, first, journal>>

\* User retries same text after unknown outcome; reuse the durable key and frozen wire payload. Same-key provider replay is assumed.
RepeatIntent ==
    /\ reloaded /\ sent=1
    /\ sent' = (2)
    /\ accepted' = (IF key=0 THEN accepted ELSE accepted+1)
    /\ UNCHANGED <<key, first, reloaded, journal>>

Next == FirstSend \/ Admit \/ ReceiveReceipt \/ LoseReceiptAndReload \/ RepeatIntent
Spec == Init /\ [][Next]_vars

RetrySameIntentOnce == accepted<=1
ReportedHasJournal == first="reported" => journal
====
