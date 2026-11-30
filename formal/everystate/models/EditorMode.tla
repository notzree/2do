---- MODULE EditorMode ----
EXTENDS Naturals, FiniteSets
\* Normal/insert state, selection and inline slash menu. One mounted editor scope; keyboard layout/individual keybindings omitted.
VARIABLES mode, selection, menu
vars == <<mode, selection, menu>>

Init ==
    /\ mode = "normal"
    /\ selection = "text"
    /\ menu = FALSE

TypeOK ==
    /\ mode \in {"normal", "insert"}
    /\ selection \in {"text", "node"}
    /\ menu \in BOOLEAN

\* beginNotebookInsert/NotebookVim enters insert mode.
Insert ==
    /\ TRUE
    /\ mode' = ("insert")
    /\ UNCHANGED <<selection, menu>>

\* Editor slash dismissal or return to normal mode resets menu.
Escape ==
    /\ TRUE
    /\ mode' = ("normal")
    /\ menu' = (FALSE)
    /\ UNCHANGED <<selection>>

\* Suggestion shown for matching active textual slash input.
Slash ==
    /\ mode="insert" /\ selection="text"
    /\ menu' = (TRUE)
    /\ UNCHANGED <<mode, selection>>

\* Notebook navigation moves selection to atomic reference.
SelectNode ==
    /\ TRUE
    /\ selection' = ("node")
    /\ menu' = (FALSE)
    /\ UNCHANGED <<mode>>

\* Return to text selection.
SelectText ==
    /\ TRUE
    /\ selection' = ("text")
    /\ UNCHANGED <<mode, menu>>

Next == Insert \/ Escape \/ Slash \/ SelectNode \/ SelectText
Spec == Init /\ [][Next]_vars

SuggestionNeedsText == menu => (selection="text" /\ mode="insert")
====
