---- MODULE RecurringOccurrence ----
EXTENDS Naturals
\* Two occurrence dates. Viewport reads and the daily alarm share the same
\* atomic existence check. A user can skip an already projected occurrence.
VARIABLES rows, skipped
vars == <<rows,skipped>>
Dates == {1,2}
Init == /\ rows = {} /\ skipped = {}
Project(d) == /\ d \notin skipped /\ rows' = rows \cup {d} /\ UNCHANGED skipped
Skip(d) == /\ d \in rows /\ rows' = rows \ {d} /\ skipped' = skipped \cup {d}
Next == \E d \in Dates : Project(d) \/ Skip(d)
TypeOK == /\ rows \subseteq Dates /\ skipped \subseteq Dates
SkipSurvivesReplay == rows \intersect skipped = {}
Spec == Init /\ [][Next]_vars
====
