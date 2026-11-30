---- MODULE MailCursor ----
EXTENDS Naturals, FiniteSets
\* One mail ID on a two-page scan. Model durable deduplication after the receiver; production receiveEmail is a no-op.
VARIABLES phase, page, delivered, enqueues, epoch, pending
vars == <<phase, page, delivered, enqueues, epoch, pending>>

Init ==
    /\ phase = "changes"
    /\ page = 0
    /\ delivered = FALSE
    /\ enqueues = 0
    /\ epoch = "on"
    /\ pending = FALSE

TypeOK ==
    /\ phase \in {"changes", "recover", "complete"}
    /\ page \in 0..2
    /\ delivered \in BOOLEAN
    /\ enqueues \in 0..1
    /\ epoch \in {"on", "off"}
    /\ pending \in BOOLEAN

\* readMailPage handles expired cursor by obtaining a replacement baseline before listing.
ExpireCursor ==
    /\ phase="changes"
    /\ phase' = ("recover")
    /\ page' = (0)
    /\ UNCHANGED <<delivered, enqueues, epoch, pending>>

\* mail() transaction records received marker and enqueues only with active consent.
ObserveID ==
    /\ phase#"complete" /\ ~delivered
    /\ delivered' = (TRUE)
    /\ enqueues' = (IF epoch="on" THEN 1 ELSE 0)
    /\ pending' = (epoch="on")
    /\ UNCHANGED <<phase, page, epoch>>

\* Checkpoint only after page delivery.
Checkpoint ==
    /\ delivered /\ page<2
    /\ page' = (page+1)
    /\ phase' = (IF page=1 THEN "complete" ELSE phase)
    /\ UNCHANGED <<delivered, enqueues, epoch, pending>>

\* Lost acknowledgement can repeat page with same seen key.
RetryPage ==
    /\ delivered /\ page<2
    /\ delivered' = (TRUE)
    /\ UNCHANGED <<phase, page, enqueues, epoch, pending>>

\* setMailSuggestions clears pending job rows.
Disable ==
    /\ epoch="on"
    /\ epoch' = ("off")
    /\ pending' = (FALSE)
    /\ UNCHANGED <<phase, page, delivered, enqueues>>

\* MailSuggestions.processOne deletes on successful delivery.
Deliver ==
    /\ pending /\ epoch="on"
    /\ pending' = (FALSE)
    /\ UNCHANGED <<phase, page, delivered, enqueues, epoch>>

Next == ExpireCursor \/ ObserveID \/ Checkpoint \/ RetryPage \/ Disable \/ Deliver
Spec == Init /\ [][Next]_vars

DisabledHasNoQueuedMessage == epoch="off" => ~pending
CheckpointHasDelivery == page>0 => delivered
====
