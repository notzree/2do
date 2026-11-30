---- MODULE SocketBootstrap ----
EXTENDS Naturals, FiniteSets
\* Browser comes online during the first IndexedDB read. Connection handles are numbered 1 and 2.
VARIABLES disk, probe, current, firstAlive, secondAlive, closed
vars == <<disk, probe, current, firstAlive, secondAlive, closed>>

Init ==
    /\ disk = FALSE
    /\ probe = FALSE
    /\ current = 0
    /\ firstAlive = FALSE
    /\ secondAlive = FALSE
    /\ closed = FALSE

TypeOK ==
    /\ disk \in BOOLEAN
    /\ probe \in BOOLEAN
    /\ current \in 0..2
    /\ firstAlive \in BOOLEAN
    /\ secondAlive \in BOOLEAN
    /\ closed \in BOOLEAN

\* online sees no current OPEN/CONNECTING socket and calls reconnect/session.
OnlineEvent ==
    /\ ~disk /\ ~probe /\ current=0 /\ ~closed
    /\ probe' = (TRUE)
    /\ UNCHANGED <<disk, current, firstAlive, secondAlive, closed>>

\* reconnect checks current socket before connect.
ProbeReturns ==
    /\ probe /\ current=0 /\ ~closed
    /\ current' = (1)
    /\ firstAlive' = (TRUE)
    /\ probe' = (FALSE)
    /\ UNCHANGED <<disk, secondAlive, closed>>

\* disk.whenSynced calls connect unconditionally, replacing this.socket.
DiskReady ==
    /\ ~disk /\ ~closed
    /\ disk' = (TRUE)
    /\ current' = (IF current=1 THEN 2 ELSE 1)
    /\ firstAlive' = (TRUE)
    /\ secondAlive' = (current=1)
    /\ UNCHANGED <<probe, closed>>

\* destroy closes only this.socket, clears its callbacks.
Unmount ==
    /\ ~closed
    /\ closed' = (TRUE)
    /\ firstAlive' = (IF current=1 THEN FALSE ELSE firstAlive)
    /\ secondAlive' = (FALSE)
    /\ UNCHANGED <<disk, probe, current>>

Next == OnlineEvent \/ ProbeReturns \/ DiskReady \/ Unmount
Spec == Init /\ [][Next]_vars

OneSocketPerEditor == ~(firstAlive /\ secondAlive)
UnmountReleasesAll == closed => (~firstAlive /\ ~secondAlive)
====
