---- MODULE SubtaskOrder ----
EXTENDS Naturals, FiniteSets
\* Two children and one competing reorder. Only a permutation of current children at the observed ordinal ordering may commit.
VARIABLES order, snapshot, submitted, removed
vars == <<order, snapshot, submitted, removed>>

Init ==
    /\ order = "AB"
    /\ snapshot = "AB"
    /\ submitted = FALSE
    /\ removed = FALSE

TypeOK ==
    /\ order \in {"AB", "BA", "A"}
    /\ snapshot \in {"AB", "BA"}
    /\ submitted \in BOOLEAN
    /\ removed \in BOOLEAN

\* Another reorder of both children.
Compete ==
    /\ order="AB"
    /\ order' = ("BA")
    /\ UNCHANGED <<snapshot, submitted, removed>>

\* Task deletion changes actual sibling set.
Remove ==
    /\ ~removed
    /\ order' = ("A")
    /\ removed' = (TRUE)
    /\ UNCHANGED <<snapshot, submitted>>

\* reorderSubtasks compares live list to before, then validates union and distinct child IDs.
Reorder ==
    /\ order=snapshot
    /\ order' = ("BA")
    /\ submitted' = (TRUE)
    /\ UNCHANGED <<snapshot, removed>>

Next == Compete \/ Remove \/ Reorder
Spec == Init /\ [][Next]_vars

NeverResurrect == removed => order="A"
====
