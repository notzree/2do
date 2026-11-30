---- MODULE RefLabels ----
EXTENDS Naturals, FiniteSets
\* One embedded title. fetched means this label is settled (no newer invalidation
\* queued or fetch pending). The old label may remain visible during delivery.
VARIABLES attached, title, label, fetched, hint
vars == <<attached,title,label,fetched,hint>>
Init == /\ attached=FALSE /\ title=0 /\ label=0 /\ fetched=FALSE /\ hint=FALSE
TypeOK == /\ attached \in BOOLEAN /\ title \in 0..1 /\ label \in 0..1
          /\ fetched \in BOOLEAN /\ hint \in BOOLEAN
\* Mount with a page containing one reference.
Attach == /\ ~attached /\ attached'=TRUE /\ UNCHANGED <<title,label,fetched,hint>>
\* A committed rename records a page-specific hint in the same SQL transaction.
RenameTask == /\ attached /\ title=0 /\ title'=1 /\ hint'=TRUE /\ fetched'=FALSE
              /\ UNCHANGED <<attached,label>>
\* Post-commit broadcast, or reconnect invalidation, cancels stale queries and refetches.
DeliverHint == /\ hint /\ hint'=FALSE /\ fetched'=FALSE /\ UNCHANGED <<attached,title,label>>
\* A completed current-generation GET supplies the current title.
Fetch == /\ attached /\ ~hint /\ ~fetched /\ fetched'=TRUE /\ label'=title
         /\ UNCHANGED <<attached,title,hint>>
Next == Attach \/ RenameTask \/ DeliverHint \/ Fetch
Spec == Init /\ [][Next]_vars
VisibleLabelCurrent == fetched => label=title
====
