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
    /\ phase \in {"start", "wire", "normalized", "accepted", "rejected"}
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

\* A Yjs update can carry the converter-generated empty attrs on a supported mark.
Encode ==
    /\ phase="start"
    /\ phase' = ("wire")
    /\ extraAttrs' = (mark#"plain")
    /\ UNCHANGED <<mark>>

\* The projection canonicalizes no-attribute marks before applying the strict notebook validator.
Normalize ==
    /\ phase="wire"
    /\ phase' = "normalized"
    /\ extraAttrs' = FALSE
    /\ UNCHANGED mark

\* The validator still rejects extra attributes. The earlier step removed only empty attrs.
Validate ==
    /\ phase="normalized"
    /\ phase' = (IF extraAttrs THEN "rejected" ELSE "accepted")
    /\ UNCHANGED <<mark, extraAttrs>>

Next == Bold \/ Italic \/ Underline \/ Encode \/ Normalize \/ Validate
Spec == Init /\ [][Next]_vars

SupportedMarkRoundTrips == phase#"rejected"
PlainAccepted == (mark="plain" /\ phase#"start") => ~extraAttrs
====
