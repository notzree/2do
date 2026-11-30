---- MODULE ClassificationPoll ----
EXTENDS Naturals
\* One visible observer. Age buckets represent unchanged data <6s, <30s, or older.
\* TanStack owns the timer and default background suspension. A changed busy JSON
\* response gets a new object; unchanged payloads retain their reference.
VARIABLES phase, age, failed, seconds
vars == <<phase,age,failed,seconds>>
Legacy == FALSE
Interval(p,a,f) == IF p#"busy" THEN 0 ELSE IF Legacy THEN 1
                     ELSE IF f THEN 30 ELSE IF a=0 THEN 1 ELSE IF a=1 THEN 5 ELSE 15
\* The fast interval is encoded as 1 (actual duration 1.5s).
Init == /\ phase="empty" /\ age=0 /\ failed=FALSE /\ seconds=0
TypeOK == /\ phase \in {"empty","busy","terminal"} /\ age \in 0..2
          /\ failed \in BOOLEAN /\ seconds \in {0,1,5,15,30}
Changed(p) == /\ phase'=p /\ age'=0 /\ failed'=FALSE /\ seconds'=Interval(p,0,FALSE)
Same == /\ phase="busy" /\ age'=IF age=2 THEN 2 ELSE age+1
        /\ failed'=FALSE /\ UNCHANGED phase /\ seconds'=Interval(phase,age',FALSE)
ReadError == /\ failed'=TRUE /\ UNCHANGED <<phase,age>> /\ seconds'=Interval(phase,age,TRUE)
Next == (\E p \in {"busy","terminal"}: Changed(p)) \/ Same \/ ReadError
Spec == Init /\ [][Next]_vars
NoIdlePolling == phase#"busy" => seconds=0
SlowWhenUnchanged == phase="busy" /\ age=2 => seconds>=15
BackOffOnError == phase="busy" /\ failed => seconds=30
====
