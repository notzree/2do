---- MODULE VersionedForm ----
EXTENDS Naturals, FiniteSets
\* One edited field, an independent field, a captured base and two competing values. Widget receives fresh resource data during editing.
VARIABLES base, remote, other, draft, phase, lost
vars == <<base, remote, other, draft, phase, lost>>

Init ==
    /\ base = 0
    /\ remote = 0
    /\ other = 0
    /\ draft = 0
    /\ phase = "view"
    /\ lost = FALSE

TypeOK ==
    /\ base \in 0..1
    /\ remote \in 0..2
    /\ other \in 0..1
    /\ draft \in 0..2
    /\ phase \in {"view", "edit", "saved", "conflict"}
    /\ lost \in BOOLEAN

\* taskForm snapshots base document.
Open ==
    /\ phase="view" /\ remote=0
    /\ phase' = ("edit")
    /\ base' = (remote)
    /\ draft' = (1)
    /\ UNCHANGED <<remote, other, lost>>

\* Unrelated field changed after editor opened.
EditOther ==
    /\ other=0
    /\ other' = (1)
    /\ UNCHANGED <<base, remote, draft, phase, lost>>

\* Alternate writer sets a third value on the selected field.
EditSame ==
    /\ remote=0 /\ phase="edit"
    /\ remote' = (2)
    /\ UNCHANGED <<base, other, draft, phase, lost>>

\* prepareTaskEdit compares base/current/desired per field.
Submit ==
    /\ phase="edit"
    /\ phase' = (IF remote=base \/ remote=draft THEN "saved" ELSE "conflict")
    /\ remote' = (IF remote=base THEN draft ELSE remote)
    /\ lost' = (remote#base /\ remote#draft /\ remote=base)
    /\ UNCHANGED <<base, other, draft>>

\* Cancel/reload the conflicted edit.
Reload ==
    /\ phase="conflict"
    /\ phase' = ("view")
    /\ UNCHANGED <<base, remote, other, draft, lost>>

Next == Open \/ EditOther \/ EditSame \/ Submit \/ Reload
Spec == Init /\ [][Next]_vars

ConflictKeepsLatest == phase="conflict" => remote=2
SavedApplied == phase="saved" => remote=draft
====
