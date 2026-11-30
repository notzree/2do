---- MODULE ReferenceFetch ----
EXTENDS Naturals
\* One transient failure followed by a healthy provider. "failed" means paused
\* offline; "retry" is a scheduled retry with bounded backoff.
VARIABLES state, online, hadFailure
vars == <<state,online,hadFailure>>
Init == /\ state="noRef" /\ online=TRUE /\ hadFailure=FALSE
TypeOK == /\ state \in {"noRef","fetching","failed","retry","loaded"}
          /\ online \in BOOLEAN /\ hadFailure \in BOOLEAN
Embed == /\ state="noRef" /\ state'="fetching" /\ UNCHANGED <<online,hadFailure>>
FetchOK == /\ state="fetching" /\ online /\ state'="loaded" /\ UNCHANGED <<online,hadFailure>>
TransientFailure == /\ state="fetching" /\ ~hadFailure /\ hadFailure'=TRUE
                    /\ (\/ /\ online'=FALSE /\ state'="failed"
                        \/ /\ online'=TRUE /\ state'="retry")
NetworkReturns == /\ ~online /\ online'=TRUE /\ state'="retry" /\ UNCHANGED hadFailure
Retry == /\ online /\ state="retry" /\ state'="fetching" /\ UNCHANGED <<online,hadFailure>>
Next == Embed \/ FetchOK \/ TransientFailure \/ NetworkReturns \/ Retry
Spec == Init /\ [][Next]_vars
RecoveryScheduled == (state="failed" /\ online) => FALSE
====
