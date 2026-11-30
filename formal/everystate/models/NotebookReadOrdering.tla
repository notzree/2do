---- MODULE NotebookReadOrdering ----
EXTENDS Naturals, FiniteSets
\* Two page revisions, one PUT response and a GET delivered while it is pending.
VARIABLES local, server, saving, pending, seen, sent
vars == <<local, server, saving, pending, seen, sent>>

Init ==
    /\ local = 0
    /\ server = 0
    /\ saving = FALSE
    /\ pending = FALSE
    /\ seen = 0
    /\ sent = FALSE

TypeOK ==
    /\ local \in 0..2
    /\ server \in 0..2
    /\ saving \in BOOLEAN
    /\ pending \in BOOLEAN
    /\ seen \in 0..2
    /\ sent \in BOOLEAN

\* DayBuffer.startFlush captures draft at rev 0.
Put ==
    /\ ~sent
    /\ saving' = (TRUE)
    /\ sent' = (TRUE)
    /\ UNCHANGED <<local, server, pending, seen>>

\* Notebook.saveDay commits rev 1.
Commit ==
    /\ saving /\ server=0
    /\ server' = (1)
    /\ pending' = (TRUE)
    /\ UNCHANGED <<local, saving, seen, sent>>

\* Another client saves at rev 1.
OtherEdit ==
    /\ server=1
    /\ server' = (2)
    /\ UNCHANGED <<local, saving, pending, seen, sent>>

\* DayBuffer.receive retains the highest GET revision while a save is outstanding.
Receive ==
    /\ server>seen
    /\ seen' = (server)
    /\ local' = (IF saving THEN local ELSE server)
    /\ UNCHANGED <<server, saving, pending, sent>>

\* With no newer local draft, save publishes the newest of the PUT receipt, retained GET, and same-scope cache.
PutAck ==
    /\ pending
    /\ local' = (IF seen>1 THEN seen ELSE 1)
    /\ pending' = (FALSE)
    /\ saving' = (FALSE)
    /\ UNCHANGED <<server, seen, sent>>

Next == Put \/ Commit \/ OtherEdit \/ Receive \/ PutAck
Spec == Init /\ [][Next]_vars

ObservedRevisionRetained == (~saving /\ sent /\ ~pending) => local>=seen
====
