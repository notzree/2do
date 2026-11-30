---- MODULE RichTextRoundTrip ----
EXTENDS Naturals, FiniteSets
\* One valid Tiptap mark. Track the mark representation across the Yjs-to-notebook conversion.
VARIABLES mark, phase, extraAttrs
vars == <<mark, phase, extraAttrs>>

Init ==
    /\ mark = "plain"
    /\ phase = "start"
    /\ extraAttrs = FALSE

TypeOK ==
    /\ mark \in {"plain", "strong", "em", "underline"}
    /\ phase \in {"start", "wire", "accepted", "rejected"}
    /\ extraAttrs \in BOOLEAN

\* Shared editor toggleMark or classic formatted page.
Bold ==
    /\ phase="start"
    /\ mark' = ("strong")
    /\ UNCHANGED <<phase, extraAttrs>>

\* Tiptap em mark.
Italic ==
    /\ phase="start"
    /\ mark' = ("em")
    /\ UNCHANGED <<phase, extraAttrs>>

\* Tiptap underline mark.
Underline ==
    /\ phase="start"
    /\ mark' = ("underline")
    /\ UNCHANGED <<phase, extraAttrs>>

\* yXmlFragmentToProsemirrorJSON adds attrs even for marks with no attributes.
Encode ==
    /\ phase="start"
    /\ phase' = ("wire")
    /\ extraAttrs' = (mark#"plain")
    /\ UNCHANGED <<mark>>

\* projection parses notebookDoc; mark is a strict object with only type. Socket drops candidate; HTTP returns 400.
Validate ==
    /\ phase="wire"
    /\ phase' = (IF extraAttrs THEN "rejected" ELSE "accepted")
    /\ UNCHANGED <<mark, extraAttrs>>

Next == Bold \/ Italic \/ Underline \/ Encode \/ Validate
Spec == Init /\ [][Next]_vars

SupportedMarkRoundTrips == phase#"rejected"
PlainAccepted == (mark="plain" /\ phase#"start") => ~extraAttrs
====
