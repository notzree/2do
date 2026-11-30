---- MODULE DevicePush ----
EXTENDS Naturals, FiniteSets
\* A single device has a queued notice when its subscription changes.
VARIABLES device, notice, queued
vars == <<device, notice, queued>>

Init ==
    /\ device = "absent"
    /\ notice = "none"
    /\ queued = FALSE

TypeOK ==
    /\ device \in {"absent", "original", "rotated"}
    /\ notice \in {"none", "due", "delivered"}
    /\ queued \in BOOLEAN

\* PlannerReminders.subscribe inserts a device
Subscribe ==
    /\ device="absent"
    /\ device' = ("original")
    /\ UNCHANGED <<notice, queued>>

\* emit/queueWorkspacePush stores work referencing the device.
Publish ==
    /\ device#"absent" /\ notice="none"
    /\ notice' = ("due")
    /\ queued' = (TRUE)
    /\ UNCHANGED <<device>>

\* subscribe with changed subscription: DELETE by ID or endpoint cascades pending jobs, then INSERT.
RenewKeys ==
    /\ device="original"
    /\ device' = ("rotated")
    /\ queued' = (FALSE)
    /\ UNCHANGED <<notice>>

\* claimPush + successful send and receipt cleanup.
Send ==
    /\ queued
    /\ queued' = (FALSE)
    /\ notice' = ("delivered")
    /\ UNCHANGED <<device>>

Next == Subscribe \/ Publish \/ RenewKeys \/ Send
Spec == Init /\ [][Next]_vars

PendingStillDeliverable == notice="due" => queued
DeliveredHasNoJob == notice="delivered" => ~queued
====
