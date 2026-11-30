---- MODULE ClassificationAdmission ----
EXTENDS Naturals
\* A single task and immutable capture. A stored manual retry may reuse the
\* capture only while currentInput is true. Each enqueue replaces the generation.
VARIABLES phase, generation, currentInput, raw, attempt, manualRequests
vars == <<phase,generation,currentInput,raw,attempt,manualRequests>>
Init == /\ phase="absent" /\ generation=0 /\ currentInput=FALSE /\ raw=FALSE /\ attempt=0 /\ manualRequests=0
TypeOK == /\ phase \in {"absent","idle","due","leased","failed"}
          /\ generation \in 0..3 /\ currentInput \in BOOLEAN /\ raw \in BOOLEAN
          /\ attempt \in 0..3 /\ manualRequests \in 0..2
Capture(enabled) == /\ phase="absent" /\ generation<3 /\ generation'=generation+1
                    /\ currentInput'=TRUE /\ raw'=enabled /\ phase'=IF enabled THEN "due" ELSE "idle"
                    /\ attempt'=0 /\ UNCHANGED manualRequests
Rename == /\ phase#"absent" /\ generation<3 /\ generation'=generation+1
          /\ currentInput'=FALSE /\ raw'=FALSE /\ phase'="due" /\ attempt'=0 /\ UNCHANGED manualRequests
Request == /\ phase#"absent" /\ manualRequests<2 /\ manualRequests'=manualRequests+1
           /\ IF phase \in {"due","leased"}
                 THEN UNCHANGED <<phase,generation,attempt,raw>>
                 ELSE /\ generation<3 /\ generation'=generation+1 /\ phase'="due"
                      /\ attempt'=0 /\ raw'=currentInput
           /\ UNCHANGED currentInput
Claim == /\ phase="due" /\ attempt<3 /\ phase'="leased" /\ attempt'=attempt+1
         /\ UNCHANGED <<generation,currentInput,raw,manualRequests>>
Fail == /\ phase="leased" /\ phase'=IF attempt=3 THEN "failed" ELSE "due"
        /\ UNCHANGED <<generation,currentInput,raw,attempt,manualRequests>>
Finish == /\ phase="leased" /\ phase'="idle" /\ raw'=FALSE
          /\ UNCHANGED <<generation,currentInput,attempt,manualRequests>>
Delete == /\ phase#"absent" /\ phase'="absent" /\ raw'=FALSE /\ currentInput'=FALSE /\ attempt'=0
          /\ UNCHANGED <<generation,manualRequests>>
Next == (\E e \in BOOLEAN: Capture(e)) \/ Rename \/ Request \/ Claim \/ Fail \/ Finish \/ Delete
Spec == Init /\ [][Next]_vars
NoSupersededCapture == raw => currentInput
ExhaustionIsTerminal == phase="failed" => attempt=3
DeletedHasNoWork == phase="absent" => ~raw /\ attempt=0
CoalesceActiveRequest == [][(Request /\ phase \in {"due","leased"}) => UNCHANGED <<generation,attempt,raw>>]_vars
====
