---- MODULE DraftApproval ----
EXTENDS Naturals, FiniteSets
\* A device preview snapshots values before UI confirmation. A changed local editor refuses a stale apply.
VARIABLES version, snap, state
vars == <<version, snap, state>>

Init ==
    /\ version = 0
    /\ snap = 0
    /\ state = "new"

TypeOK ==
    /\ version \in 0..1
    /\ snap \in 0..1
    /\ state \in {"new", "waiting", "applied", "unavailable", "rejected"}

\* prepareDraftEdit freezes ProseMirror state and registers apply closure.
Prepare ==
    /\ state="new"
    /\ snap' = (version)
    /\ state' = ("waiting")
    /\ UNCHANGED <<version>>

\* A local edit or document replacement changes the editor state.
Change ==
    /\ state="waiting" /\ version=0
    /\ version' = (1)
    /\ UNCHANGED <<snap, state>>

\* Apply checks editor identity/current state before dispatch.
Approve ==
    /\ state="waiting"
    /\ state' = (IF snap=version THEN "applied" ELSE "unavailable")
    /\ UNCHANGED <<version, snap>>

\* User rejects from device.
Decline ==
    /\ state="waiting"
    /\ state' = ("rejected")
    /\ UNCHANGED <<version, snap>>

Next == Prepare \/ Change \/ Approve \/ Decline
Spec == Init /\ [][Next]_vars

AppliedCurrentPreview == state="applied" => snap=version
====
