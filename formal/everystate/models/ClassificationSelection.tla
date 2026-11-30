---- MODULE ClassificationSelection ----
EXTENDS Naturals, FiniteSets
\* Two candidates in registration order. Scores abstract missing/invalid (0),
\* at or below threshold (1), and two strictly passing ranks (2 and 3).
VARIABLES score, blocked, winner, stage
vars == <<score,blocked,winner,stage>>
Candidates == 1..2
Init == /\ score \in [Candidates -> 0..3] /\ blocked \in SUBSET Candidates
        /\ winner=0 /\ stage="answered"
TypeOK == /\ score \in [Candidates -> 0..3] /\ blocked \in SUBSET Candidates
          /\ winner \in 0..2 /\ stage \in {"answered","saved","retry"}
Eligible(i) == i \notin blocked /\ score[i]>1
Settle == /\ stage="answered"
          /\ LET complete == \A i \in Candidates: score[i]#0
             IN /\ stage'=IF complete THEN "saved" ELSE "retry"
                /\ winner'=IF ~complete THEN 0
                            ELSE IF Eligible(1) /\ (~Eligible(2) \/ score[1]>=score[2]) THEN 1
                            ELSE IF Eligible(2) THEN 2 ELSE 0
          /\ UNCHANGED <<score,blocked>>
Spec == Init /\ [][Settle]_vars /\ WF_vars(Settle)
OnlyCompleteDecisions == stage="saved" => (\A i \in Candidates: score[i]#0)
WinnerIsEligible == winner#0 => Eligible(winner)
WinnerIsMaximal == stage="saved" => (\A i \in Candidates: Eligible(i) =>
                      winner#0 /\ (\E w \in Candidates: w=winner /\ score[w]>=score[i]))
StableTie == stage="saved" /\ Eligible(1) /\ Eligible(2) /\ score[1]=score[2] => winner=1
====
