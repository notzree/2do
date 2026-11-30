---- MODULE SharedReplay ----
EXTENDS Naturals, FiniteSets
\* One discontinuous connection. Each side owns an independent Yjs operation, and exchanges the difference from the other state vector.
VARIABLES server, device, online, synced
vars == <<server, device, online, synced>>

Init ==
    /\ server = {}
    /\ device = {}
    /\ online = TRUE
    /\ synced = FALSE

TypeOK ==
    /\ server \in SUBSET {1,2}
    /\ device \in SUBSET {1,2}
    /\ online \in BOOLEAN
    /\ synced \in BOOLEAN

\* Application of a local Yjs change; persistence retains the device state.
LocalEdit ==
    /\ 1 \notin device
    /\ device' = (device \cup {1})
    /\ synced' = (FALSE)
    /\ UNCHANGED <<server, online>>

\* HTTP agent commit reconciles the day projection to Yjs.
AgentEdit ==
    /\ 2 \notin server
    /\ server' = (server \cup {2})
    /\ synced' = (FALSE)
    /\ UNCHANGED <<device, online>>

\* Transient socket close retains doc state.
Disconnect ==
    /\ online
    /\ online' = (FALSE)
    /\ synced' = (FALSE)
    /\ UNCHANGED <<server, device>>

\* Upgrade and state-vector handshake.
Reconnect ==
    /\ ~online
    /\ online' = (TRUE)
    /\ UNCHANGED <<server, device, synced>>

\* Abstract completed two-sided state-vector sync with delivery and ACK.
Exchange ==
    /\ online
    /\ server' = (server \cup device)
    /\ device' = (server \cup device)
    /\ synced' = (TRUE)
    /\ UNCHANGED <<online>>

Next == LocalEdit \/ AgentEdit \/ Disconnect \/ Reconnect \/ Exchange
Spec == Init /\ [][Next]_vars

ConvergedAfterAck == synced => server=device
====
