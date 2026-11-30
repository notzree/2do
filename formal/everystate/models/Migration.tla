---- MODULE Migration ----
EXTENDS Naturals, FiniteSets
\* Legacy table adoption, ordered migrations and change journal are wrapped in a SQLite transaction.
VARIABLES legacy, journal, schema, staged
vars == <<legacy, journal, schema, staged>>

Init ==
    /\ legacy = TRUE
    /\ journal = FALSE
    /\ schema = 0
    /\ staged = FALSE

TypeOK ==
    /\ legacy \in BOOLEAN
    /\ journal \in BOOLEAN
    /\ schema \in 0..2
    /\ staged \in BOOLEAN

\* migratePlanner inspects old tables and stages an upgrade.
Begin ==
    /\ ~staged /\ schema<2
    /\ staged' = (TRUE)
    /\ UNCHANGED <<legacy, journal, schema>>

\* Commit the migration and its journal together.
Commit ==
    /\ staged
    /\ staged' = (FALSE)
    /\ schema' = (schema+1)
    /\ journal' = (TRUE)
    /\ legacy' = (FALSE)

\* Abort or injected failure rolls back SQLite, including the journal.
Rollback ==
    /\ staged
    /\ staged' = (FALSE)
    /\ UNCHANGED <<legacy, journal, schema>>

Next == Begin \/ Commit \/ Rollback
Spec == Init /\ [][Next]_vars

NoHalfMigratedSchema == (schema>0)=journal
LegacyAdopted == journal => ~legacy
====
