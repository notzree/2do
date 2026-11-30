---- MODULE PersistenceBoot ----
EXTENDS Naturals, FiniteSets
\* Yjs IndexeddbPersistence.whenSynced resolves only after the database opens. Normal stable online network.
VARIABLES disk, network, wire, reported
vars == <<disk, network, wire, reported>>

Init ==
    /\ disk = "opening"
    /\ network = TRUE
    /\ wire = FALSE
    /\ reported = FALSE

TypeOK ==
    /\ disk \in {"opening", "ready", "error"}
    /\ network \in BOOLEAN
    /\ wire \in BOOLEAN
    /\ reported \in BOOLEAN

\* indexeddb open and initial updates are read.
DatabaseReady ==
    /\ disk="opening"
    /\ disk' = ("ready")
    /\ UNCHANGED <<network, wire, reported>>

\* IndexedDB open rejects (storage policy, database open failure). No handling on whenSynced.
DatabaseDenied ==
    /\ disk="opening"
    /\ disk' = ("error")
    /\ UNCHANGED <<network, wire, reported>>

\* constructor calls connect from disk.whenSynced.then.
Connect ==
    /\ disk="ready" /\ network
    /\ wire' = (TRUE)
    /\ UNCHANGED <<disk, network, reported>>

Next == DatabaseReady \/ DatabaseDenied \/ Connect
Spec == Init /\ [][Next]_vars

BootFailureIsActionable == disk="error" => (wire \/ reported)
====
