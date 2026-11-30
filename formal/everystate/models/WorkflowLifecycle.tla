---- MODULE WorkflowLifecycle ----
EXTENDS Naturals, FiniteSets
\* Attach, estimate, edit during a provider call, disable/reinstall and command replay; summarized current-version plugin.
VARIABLES enabled, attached, state, token, old, pending, credits, receipt
vars == <<enabled, attached, state, token, old, pending, credits, receipt>>

Init ==
    /\ enabled = TRUE
    /\ attached = FALSE
    /\ state = "empty"
    /\ token = 0
    /\ old = 0
    /\ pending = FALSE
    /\ credits = 0
    /\ receipt = FALSE

TypeOK ==
    /\ enabled \in BOOLEAN
    /\ attached \in BOOLEAN
    /\ state \in {"empty", "estimating", "review", "logged"}
    /\ token \in 0..2
    /\ old \in 0..2
    /\ pending \in BOOLEAN
    /\ credits \in 0..1
    /\ receipt \in BOOLEAN

\* TaskPlugins attaches an active subtype.
Attach ==
    /\ enabled /\ ~attached
    /\ attached' = (TRUE)
    /\ UNCHANGED <<enabled, state, token, old, pending, credits, receipt>>

\* Nutrition workflow starts a fenced effect.
Estimate ==
    /\ enabled /\ attached /\ state="empty" /\ token<2
    /\ state' = ("estimating")
    /\ token' = (token+1)
    /\ old' = (token+1)
    /\ pending' = (TRUE)
    /\ UNCHANGED <<enabled, attached, credits, receipt>>

\* PluginWorkflows.settle checks current job and versions.
Finish ==
    /\ enabled /\ pending /\ old=token
    /\ state' = ("review")
    /\ pending' = (FALSE)
    /\ UNCHANGED <<enabled, attached, token, old, credits, receipt>>

\* command transitions and writes observations/receipt atomically.
Log ==
    /\ enabled /\ attached /\ ~receipt /\ state \in {"review","empty"}
    /\ state' = ("logged")
    /\ credits' = (1)
    /\ receipt' = (TRUE)
    /\ UNCHANGED <<enabled, attached, token, old, pending>>

\* Same action id returns receipt.
Replay ==
    /\ receipt
    /\ credits' = (credits)
    /\ UNCHANGED <<enabled, attached, state, token, old, pending, receipt>>

\* Cancel effects on plugin disable.
Disable ==
    /\ enabled
    /\ enabled' = (FALSE)
    /\ pending' = (FALSE)
    /\ UNCHANGED <<attached, state, token, old, credits, receipt>>

\* Install new epoch and resume state.
Reinstall ==
    /\ ~enabled
    /\ enabled' = (TRUE)
    /\ state' = (IF state="estimating" THEN "empty" ELSE state)
    /\ UNCHANGED <<attached, token, old, pending, credits, receipt>>

Next == Attach \/ Estimate \/ Finish \/ Log \/ Replay \/ Disable \/ Reinstall
Spec == Init /\ [][Next]_vars

NoDisabledJob == ~enabled => ~pending
OneCredit == credits=1 => (receipt /\ state="logged")
====
