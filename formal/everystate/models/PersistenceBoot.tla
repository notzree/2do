---- MODULE PersistenceBoot ----
EXTENDS Naturals, FiniteSets
\* Independent Yjs cache hydration and network connection on a stable online network.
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

\* IndexedDB open failure is reported; the room continues in memory.
DatabaseDenied ==
    /\ disk="opening"
    /\ disk' = ("error")
    /\ reported' = TRUE
    /\ UNCHANGED <<network, wire>>

\* Socket startup is independent of IndexedDB.
Connect ==
    /\ network /\ ~wire
    /\ wire' = (TRUE)
    /\ UNCHANGED <<disk, network, reported>>

Next == DatabaseReady \/ DatabaseDenied \/ Connect
Spec == Init /\ [][Next]_vars

BootFailureIsActionable == disk="error" => (wire \/ reported)
====
