---- MODULE SharedTaskComposer ----
EXTENDS Naturals, FiniteSets
\* One request and a newer user draft. The input stays editable during the request.
VARIABLES draft, sending, newer, saved
vars == <<draft, sending, newer, saved>>

Init ==
    /\ draft = "empty"
    /\ sending = FALSE
    /\ newer = FALSE
    /\ saved = FALSE

TypeOK ==
    /\ draft \in {"empty", "first", "second"}
    /\ sending \in BOOLEAN
    /\ newer \in BOOLEAN
    /\ saved \in BOOLEAN

\* shared-day.tsx task input onChange
EnterFirst ==
    /\ draft="empty" /\ ~saved /\ ~newer
    /\ draft' = ("first")
    /\ UNCHANGED <<sending, newer, saved>>

\* onSubmit freezes the first title/command ID and sets adding.
Submit ==
    /\ draft="first" /\ ~sending
    /\ sending' = (TRUE)
    /\ UNCHANGED <<draft, newer, saved>>

\* Task title input has onChange and stays enabled.
EnterSecond ==
    /\ sending /\ ~newer
    /\ draft' = ("second")
    /\ newer' = (TRUE)
    /\ UNCHANGED <<sending, saved>>

\* Acknowledgement clears only the submitted edit generation.
Acknowledge ==
    /\ sending
    /\ draft' = (IF newer THEN draft ELSE "empty")
    /\ sending' = (FALSE)
    /\ saved' = (TRUE)
    /\ UNCHANGED <<newer>>

\* Rejected POST leaves the draft available.
Fail ==
    /\ sending
    /\ sending' = (FALSE)
    /\ UNCHANGED <<draft, newer, saved>>

Next == EnterFirst \/ Submit \/ EnterSecond \/ Acknowledge \/ Fail
Spec == Init /\ [][Next]_vars

KeepNewerDraft == (saved /\ newer) => draft="second"
====
