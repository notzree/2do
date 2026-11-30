---- MODULE AssetUpload ----
EXTENDS Naturals, FiniteSets
\* Single content-addressed blob: remote put precedes the local attachment receipt; a failed intermediate attempt can be safely retried.
VARIABLES blob, receipt, linked
vars == <<blob, receipt, linked>>

Init ==
    /\ blob = FALSE
    /\ receipt = FALSE
    /\ linked = FALSE

TypeOK ==
    /\ blob \in BOOLEAN
    /\ receipt \in BOOLEAN
    /\ linked \in BOOLEAN

\* PlannerImages.save puts bytes under owner and content digest.
Put ==
    /\ TRUE
    /\ blob' = (TRUE)
    /\ UNCHANGED <<receipt, linked>>

\* After persistence, insert local image row.
Register ==
    /\ blob
    /\ receipt' = (TRUE)
    /\ UNCHANGED <<blob, linked>>

\* Notebook.saveDay verifies ownsImage before persisting reference.
Reference ==
    /\ receipt
    /\ linked' = (TRUE)
    /\ UNCHANGED <<blob, receipt>>

Next == Put \/ Register \/ Reference
Spec == Init /\ [][Next]_vars

NoUnregisteredAttachment == linked => (receipt /\ blob)
====
