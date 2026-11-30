---- MODULE TurnScope ----
EXTENDS Naturals, FiniteSets
\* Two model settings and two possible conversation scopes; one submitted turn freezes the model and scope for consistent replays.
VARIABLES setting, granted, model, initial, denied
vars == <<setting, granted, model, initial, denied>>

Init ==
    /\ setting = 0
    /\ granted = FALSE
    /\ model = 0
    /\ initial = 0
    /\ denied = FALSE

TypeOK ==
    /\ setting \in 0..1
    /\ granted \in BOOLEAN
    /\ model \in 0..1
    /\ initial \in 0..1
    /\ denied \in BOOLEAN

\* AgentsWorkspace.grant stores model in agent_turn_scope on first use.
Grant ==
    /\ ~granted
    /\ granted' = (TRUE)
    /\ model' = (setting)
    /\ initial' = (setting)
    /\ UNCHANGED <<setting, denied>>

\* setModel changes chat-specific or default selection.
ChangeSetting ==
    /\ setting=0
    /\ setting' = (1)
    /\ UNCHANGED <<granted, model, initial, denied>>

\* Same turn returns stored model.
Replay ==
    /\ granted
    /\ model' = (model)
    /\ UNCHANGED <<setting, granted, initial, denied>>

\* Same turn with different requested scope is rejected.
DifferentScope ==
    /\ granted
    /\ denied' = (TRUE)
    /\ UNCHANGED <<setting, granted, model, initial>>

Next == Grant \/ ChangeSetting \/ Replay \/ DifferentScope
Spec == Init /\ [][Next]_vars

FrozenModel == granted => model=initial
====
