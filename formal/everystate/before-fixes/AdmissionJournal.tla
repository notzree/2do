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

\* sendChat makes random key in Zustand.
FirstSend ==
    /\ sent=0
    /\ sent' = (1)
    /\ UNCHANGED <<accepted, key, first, reloaded, journal>>

\* WorkspaceDelivery.admit and Flue accept that key.
Admit ==
    /\ sent=1 /\ first="empty"
    /\ first' = ("accepted")
    /\ accepted' = (1)
    /\ UNCHANGED <<sent, key, reloaded, journal>>

\* followDeviceSubmission stores metadata only after send resolves.
ReceiveReceipt ==
    /\ first="accepted" /\ ~reloaded
    /\ first' = ("reported")
    /\ journal' = (TRUE)
    /\ UNCHANGED <<sent, accepted, key, reloaded>>

\* Tab reloads before receiving admission; transient retry state is lost.
LoseReceiptAndReload ==
    /\ first="accepted" /\ ~journal /\ ~reloaded
    /\ reloaded' = (TRUE)
    /\ key' = (1)
    /\ UNCHANGED <<sent, accepted, first, journal>>

\* User retries same text after unknown outcome; fresh key admits a second turn.
RepeatIntent ==
    /\ reloaded /\ sent=1
    /\ sent' = (2)
    /\ accepted' = (2)
    /\ UNCHANGED <<key, first, reloaded, journal>>

Next == FirstSend \/ Admit \/ ReceiveReceipt \/ LoseReceiptAndReload \/ RepeatIntent
Spec == Init /\ [][Next]_vars

RetrySameIntentOnce == accepted<=1
ReportedHasJournal == first="reported" => journal
====
