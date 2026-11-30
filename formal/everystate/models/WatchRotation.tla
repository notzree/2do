---- MODULE WatchRotation ----
EXTENDS Naturals, FiniteSets
\* Current and replacement Google watch may overlap during renewal. Early verification notification can arrive before subscription resolves.
VARIABLES old, replacement, enabled, stopped
vars == <<old, replacement, enabled, stopped>>

Init ==
    /\ old = TRUE
    /\ replacement = "none"
    /\ enabled = TRUE
    /\ stopped = FALSE

TypeOK ==
    /\ old \in BOOLEAN
    /\ replacement \in {"none", "pending", "active", "failed"}
    /\ enabled \in BOOLEAN
    /\ stopped \in BOOLEAN

\* CalendarWatches.refresh stores provisional ID/secret before provider call.
Begin ==
    /\ enabled /\ replacement="none"
    /\ replacement' = ("pending")
    /\ UNCHANGED <<old, enabled, stopped>>

\* Store resource identifier/expiry then retire older expiring channel.
ProviderOK ==
    /\ replacement="pending"
    /\ replacement' = ("active")
    /\ old' = (FALSE)
    /\ stopped' = (TRUE)
    /\ UNCHANGED <<enabled>>

\* Remove new provisional channel; leave valid old watch and a retry clock.
ProviderFail ==
    /\ replacement="pending"
    /\ replacement' = ("failed")
    /\ UNCHANGED <<old, enabled, stopped>>

\* Refresh with empty calendars removes any active watch, including old id.
Disable ==
    /\ replacement#"pending"
    /\ enabled' = (FALSE)
    /\ old' = (FALSE)
    /\ replacement' = ("none")
    /\ stopped' = (TRUE)

Next == Begin \/ ProviderOK \/ ProviderFail \/ Disable
Spec == Init /\ [][Next]_vars

FailureKeepsOld == (enabled /\ replacement="failed") => old
RemovedOnDisable == ~enabled => ~old
====
