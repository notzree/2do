---- MODULE PreferenceMerge ----
EXTENDS Naturals, FiniteSets
\* Two same-origin tabs start with the same persisted settings. Storage event delivery is asynchronous. Each write serializes all preferences.
VARIABLES storedMode, storedKeys, bMode, editedA, editedB, refreshed
vars == <<storedMode, storedKeys, bMode, editedA, editedB, refreshed>>

Init ==
    /\ storedMode = 0
    /\ storedKeys = 0
    /\ bMode = 0
    /\ editedA = FALSE
    /\ editedB = FALSE
    /\ refreshed = FALSE

TypeOK ==
    /\ storedMode \in 0..1
    /\ storedKeys \in 0..1
    /\ bMode \in 0..1
    /\ editedA \in BOOLEAN
    /\ editedB \in BOOLEAN
    /\ refreshed \in BOOLEAN

\* Tab A Zustand setState merges into its own state; persist.setItem serializes it.
ChangeModeA ==
    /\ ~editedA
    /\ storedMode' = (1)
    /\ editedA' = (TRUE)
    /\ UNCHANGED <<storedKeys, bMode, editedB, refreshed>>

\* subscribePreferenceChanges rehydrates from storage when the storage event is handled.
NotifyB ==
    /\ TRUE
    /\ bMode' = (storedMode)
    /\ UNCHANGED <<storedMode, storedKeys, editedA, editedB, refreshed>>

\* Tab B changes keyboard settings using its own current mode.
ChangeKeysB ==
    /\ ~editedB
    /\ storedKeys' = (1)
    /\ storedMode' = (bMode)
    /\ editedB' = (TRUE)
    /\ UNCHANGED <<bMode, editedA, refreshed>>

\* Queued storage events rehydrate both tabs from the last persisted blob.
Settle ==
    /\ editedA /\ editedB
    /\ refreshed' = (TRUE)
    /\ bMode' = (storedMode)
    /\ UNCHANGED <<storedMode, storedKeys, editedA, editedB>>

Next == ChangeModeA \/ NotifyB \/ ChangeKeysB \/ Settle
Spec == Init /\ [][Next]_vars

IndependentEditsSurvive == refreshed => (storedMode=1 /\ storedKeys=1)
====
