---- MODULE SocketBootstrap ----
EXTENDS Naturals
\* One tab, asynchronous backup, up to two wire generations. A probe can
\* complete after unmount; old close callbacks are gated by socket identity.
VARIABLES disk, probe, current, issued, firstAlive, secondAlive, closed
vars == <<disk,probe,current,issued,firstAlive,secondAlive,closed>>
Init == /\ disk=FALSE /\ probe=FALSE /\ current=0 /\ issued=0 /\ firstAlive=FALSE /\ secondAlive=FALSE /\ closed=FALSE
TypeOK == /\ disk \in BOOLEAN /\ probe \in BOOLEAN /\ current \in 0..2 /\ issued \in 0..2
          /\ firstAlive \in BOOLEAN /\ secondAlive \in BOOLEAN /\ closed \in BOOLEAN
DiskReady == /\ ~disk /\ ~closed /\ disk'=TRUE /\ UNCHANGED <<current,issued,firstAlive,secondAlive,probe,closed>>
\* Owned WebSocket is stored synchronously at construction.
OpenWire == /\ ~closed /\ current=0 /\ issued<2 /\ current'=issued+1 /\ issued'=issued+1
            /\ firstAlive'=(issued=0) /\ secondAlive'=(issued=1) /\ probe'=FALSE
            /\ UNCHANGED <<disk,closed>>
InitialConnect == /\ issued=0 /\ OpenWire
WireLost == /\ ~closed /\ current#0 /\ current'=0 /\ firstAlive'=FALSE /\ secondAlive'=FALSE
            /\ UNCHANGED <<issued,disk,probe,closed>>
OnlineEvent == /\ ~closed /\ current=0 /\ ~probe /\ probe'=TRUE
               /\ UNCHANGED <<current,issued,firstAlive,secondAlive,disk,closed>>
ProbeReturns == /\ probe /\ OpenWire
OldCallback == /\ issued=2 /\ UNCHANGED vars
Unmount == /\ ~closed /\ closed'=TRUE /\ current'=0 /\ firstAlive'=FALSE /\ secondAlive'=FALSE
           /\ probe'=FALSE /\ UNCHANGED <<disk,issued>>
Next == InitialConnect \/ DiskReady \/ OnlineEvent \/ ProbeReturns \/ WireLost \/ OldCallback \/ Unmount
Spec == Init /\ [][Next]_vars
OneSocketPerEditor == ~(firstAlive /\ secondAlive)
UnmountReleasesAll == closed => (~firstAlive /\ ~secondAlive)
====
