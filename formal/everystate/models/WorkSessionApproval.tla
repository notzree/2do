---- MODULE WorkSessionApproval ----
EXTENDS Naturals
\* Two calendar revisions and one flexible interval. Calendar imports invalidate
\* a preview. Preview and apply are separate transactions. A single accepted
\* interval can later conflict with new calendar data and needs review again.
VARIABLES revision, preview, sessions, accepted, observed
vars == <<revision,preview,sessions,accepted,observed>>
Init == /\ revision=0 /\ preview=3 /\ sessions=0 /\ accepted=3 /\ observed=3
Preview == /\ preview'=revision /\ UNCHANGED <<revision,sessions,accepted,observed>>
CalendarChange == /\ revision<2 /\ revision'=revision+1 /\ UNCHANGED <<preview,sessions,accepted,observed>>
Apply == /\ preview=revision /\ revision<2 /\ sessions'=1 /\ accepted'=preview /\ observed'=revision
         /\ revision'=revision+1 /\ UNCHANGED preview
Next == Preview \/ CalendarChange \/ Apply
TypeOK == /\ revision \in 0..2 /\ preview \in 0..3 /\ sessions \in 0..1 /\ accepted \in 0..3 /\ observed \in 0..3
ReviewedRevisionApplied == sessions=0 \/ accepted=observed
Spec == Init /\ [][Next]_vars
====
