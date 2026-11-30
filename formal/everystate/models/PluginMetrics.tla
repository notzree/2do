---- MODULE PluginMetrics ----
EXTENDS Naturals, FiniteSets
\* One manual entry and its wearable match. Choose one metric source for the linked workout; clearing the manual log should expose imported metrics again.
VARIABLES manual, wearable, link, useManual
vars == <<manual, wearable, link, useManual>>

Init ==
    /\ manual = FALSE
    /\ wearable = FALSE
    /\ link = FALSE
    /\ useManual = FALSE

TypeOK ==
    /\ manual \in BOOLEAN
    /\ wearable \in BOOLEAN
    /\ link \in BOOLEAN
    /\ useManual \in BOOLEAN

\* Plugin confirmed observation materialization
Log ==
    /\ ~manual
    /\ manual' = (TRUE)
    /\ UNCHANGED <<wearable, link, useManual>>

\* FitnessImports.apply writes an imported observation.
Import ==
    /\ ~wearable
    /\ wearable' = (TRUE)
    /\ UNCHANGED <<manual, link, useManual>>

\* WorkoutTracking.decide chooses manual source.
Link ==
    /\ manual /\ wearable /\ ~link
    /\ link' = (TRUE)
    /\ useManual' = (TRUE)
    /\ UNCHANGED <<manual, wearable>>

\* Session log clear drops manual metric observation.
PreferWearable == /\ manual /\ wearable /\ ~link
                   /\ link' = TRUE /\ useManual' = FALSE /\ UNCHANGED <<manual,wearable>>
Clear ==
    /\ manual
    /\ manual' = (FALSE)
    /\ UNCHANGED <<wearable, link, useManual>>

\* Remove wearable and cascading link.
Withdraw ==
    /\ wearable
    /\ wearable' = (FALSE)
    /\ link' = (FALSE)
    /\ useManual' = (FALSE)
    /\ UNCHANGED <<manual>>

Next == Log \/ Import \/ PreferWearable \/ Link \/ Clear \/ Withdraw
Spec == Init /\ [][Next]_vars

ManualVisible == manual /\ ~(link /\ ~useManual)
ImportedVisible == wearable /\ ~(link /\ useManual /\ manual)
OneLinkedSource == link => Cardinality({x \in {1,2} : (x=1 /\ ManualVisible) \/ (x=2 /\ ImportedVisible)}) = 1
HasFallback == (wearable /\ ~manual) => ImportedVisible
====
