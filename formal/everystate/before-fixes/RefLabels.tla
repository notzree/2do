---- MODULE RefLabels ----
EXTENDS Naturals, FiniteSets
\* The joined shared editor fetches reference labels when the ID set changes. One task is embedded throughout.
VARIABLES attached, title, label, fetched
vars == <<attached, title, label, fetched>>

Init ==
    /\ attached = FALSE
    /\ title = 0
    /\ label = 0
    /\ fetched = FALSE

TypeOK ==
    /\ attached \in BOOLEAN
    /\ title \in 0..1
    /\ label \in 0..1
    /\ fetched \in BOOLEAN

\* onCreate/onUpdate computes sorted reference IDs.
Attach ==
    /\ ~attached
    /\ attached' = (TRUE)
    /\ UNCHANGED <<title, label, fetched>>

\* React useEffect keyed by api, refKey, session.viewer.
Fetch ==
    /\ attached /\ ~fetched
    /\ fetched' = (TRUE)
    /\ label' = (title)
    /\ UNCHANGED <<attached, title>>

\* Planner.update changes the task title; day_page and its ref IDs do not change.
RenameTask ==
    /\ attached /\ title=0
    /\ title' = (1)
    /\ UNCHANGED <<attached, label, fetched>>

\* A new tab/remount reissues the fetch.
ReadAgain ==
    /\ fetched /\ title#label
    /\ fetched' = (FALSE)
    /\ UNCHANGED <<attached, title, label>>

Next == Attach \/ Fetch \/ RenameTask \/ ReadAgain
Spec == Init /\ [][Next]_vars

VisibleLabelCurrent == fetched => label=title
====
