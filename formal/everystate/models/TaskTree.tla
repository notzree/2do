---- MODULE TaskTree ----
EXTENDS Naturals, FiniteSets
\* Three tasks A/B/C. Reparenting checks ancestry; removing the middle node promotes its children in the same transaction.
VARIABLES parentA, parentB, middle
vars == <<parentA, parentB, middle>>

Init ==
    /\ parentA = 0
    /\ parentB = 0
    /\ middle = TRUE

TypeOK ==
    /\ parentA \in 0..2
    /\ parentB \in 0..2
    /\ middle \in BOOLEAN

\* checkParent walks B ancestors; B encoded 1 for A, 2 for C.
AUnderB ==
    /\ middle /\ parentB#1
    /\ parentA' = (1)
    /\ UNCHANGED <<parentB, middle>>

\* Reject the reverse ancestry cycle.
BUnderA ==
    /\ middle /\ parentA#1
    /\ parentB' = (1)
    /\ UNCHANGED <<parentA, middle>>

\* Move B to root or fixed ancestor C.
BToRoot ==
    /\ middle
    /\ parentB' = (2)
    /\ UNCHANGED <<parentA, middle>>

\* Move A to root.
AToRoot ==
    /\ TRUE
    /\ parentA' = (0)
    /\ UNCHANGED <<parentB, middle>>

\* remove updates A with B parent before dropping B. C never has a parent at this bound.
RemoveB ==
    /\ middle
    /\ parentA' = (IF parentA=1 THEN parentB ELSE parentA)
    /\ parentB' = (0)
    /\ middle' = (FALSE)

Next == AUnderB \/ BUnderA \/ BToRoot \/ AToRoot \/ RemoveB
Spec == Init /\ [][Next]_vars

NoParentCycle == ~(parentA=1 /\ parentB=1)
NoRemovedParent == ~middle => parentA#1
====
