---- MODULE WorkspaceRetry ----
EXTENDS Naturals, FiniteSets
\* A secondary transaction can arm the 60-second delivery lease; busy Main reschedules in two seconds. Times 1,2 and 3 stand for now, retry and lease.
VARIABLES phase, due, alarm
vars == <<phase, due, alarm>>

Init ==
    /\ phase = "ready"
    /\ due = 1
    /\ alarm = 0

TypeOK ==
    /\ phase \in {"ready", "leased", "retry", "returned"}
    /\ due \in 0..3
    /\ alarm \in 0..3

\* process direct SQL sets token and 60s lease. Alarm is being delivered.
Claim ==
    /\ phase="ready"
    /\ phase' = ("leased")
    /\ due' = (3)
    /\ UNCHANGED <<alarm>>

\* Unrelated planner mutation sees the lease as earliest; arms 60s.
InterveningCommit ==
    /\ phase="leased" /\ alarm=0
    /\ alarm' = (due)
    /\ UNCHANGED <<phase, due>>

\* admit rejects busy Main; catch directly changes job due to short retry.
BusyMain ==
    /\ phase="leased"
    /\ phase' = ("retry")
    /\ due' = (2)
    /\ UNCHANGED <<alarm>>

\* UserPlanner.transaction samples previousDue after retry was already written. If an alarm exists and due did not change inside callback, it is preserved.
FinalCommit ==
    /\ phase="retry"
    /\ phase' = ("returned")
    /\ alarm' = (IF alarm=0 THEN due ELSE alarm)
    /\ UNCHANGED <<due>>

Next == Claim \/ InterveningCommit \/ BusyMain \/ FinalCommit
Spec == Init /\ [][Next]_vars

RetryDeadlineHonored == phase="returned" => alarm<=due /\ alarm>0
====
