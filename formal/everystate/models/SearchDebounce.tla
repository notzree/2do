---- MODULE SearchDebounce ----
EXTENDS Naturals, FiniteSets
\* Two successive nonempty search strings; cleanup cancels old timer; only the most recently settled request is usable.
VARIABLES term, settled, timer
vars == <<term, settled, timer>>

Init ==
    /\ term = 0
    /\ settled = 0
    /\ timer = FALSE

TypeOK ==
    /\ term \in 0..2
    /\ settled \in 0..2
    /\ timer \in BOOLEAN

\* useSearchTerm: update input, cleanup and arm latest timer.
Edit ==
    /\ term<2
    /\ term' = (term+1)
    /\ timer' = (TRUE)
    /\ UNCHANGED <<settled>>

\* Latest timer callback commits term captured for the current effect.
Debounce ==
    /\ timer
    /\ settled' = (term)
    /\ timer' = (FALSE)
    /\ UNCHANGED <<term>>

\* Empty term is returned immediately.
Clear ==
    /\ term#0
    /\ term' = (0)
    /\ settled' = (0)
    /\ timer' = (FALSE)

Next == Edit \/ Debounce \/ Clear
Spec == Init /\ [][Next]_vars

SettledWhenQuiet == ~timer => term=settled
====
