---- MODULE EmailFilterConsentRace ----
EXTENDS Naturals, FiniteSets
\* An incoming email read & triage run racing with a user toggling its category off,
\* adding an exclude label, or revoking triage consent.
VARIABLES filterAllowed, consentActive, analysisVersion, runState, capturedVersion, published, publishedWhileDisallowed
vars == <<filterAllowed, consentActive, analysisVersion, runState, capturedVersion, published, publishedWhileDisallowed>>

Init ==
    /\ filterAllowed = TRUE
    /\ consentActive = TRUE
    /\ analysisVersion = 1
    /\ runState = "idle"
    /\ capturedVersion = 0
    /\ published = FALSE
    /\ publishedWhileDisallowed = FALSE

TypeOK ==
    /\ filterAllowed \in BOOLEAN
    /\ consentActive \in BOOLEAN
    /\ analysisVersion \in 1..4
    /\ runState \in {"idle", "reading", "analyzing", "done"}
    /\ capturedVersion \in 0..4
    /\ published \in BOOLEAN
    /\ publishedWhileDisallowed \in BOOLEAN

\* GoogleConnection.readArrival captures analysisVersion before fetching from Gmail.
StartRead ==
    /\ runState = "idle"
    /\ consentActive
    /\ filterAllowed
    /\ runState' = "reading"
    /\ capturedVersion' = analysisVersion
    /\ UNCHANGED <<filterAllowed, consentActive, analysisVersion, published, publishedWhileDisallowed>>

\* readArrival rechecks version, filterAllowed, and consentActive before returning content.
FinishRead ==
    /\ runState = "reading"
    /\ IF capturedVersion = analysisVersion /\ filterAllowed /\ consentActive
       THEN runState' = "analyzing"
       ELSE runState' = "done"
    /\ UNCHANGED <<filterAllowed, consentActive, analysisVersion, capturedVersion, published, publishedWhileDisallowed>>

\* User disables the message's category or adds an exclude label (setMailFilterConfig bumps analysisVersion).
UserRestrictsFilter ==
    /\ filterAllowed
    /\ analysisVersion < 4
    /\ filterAllowed' = FALSE
    /\ analysisVersion' = analysisVersion + 1
    /\ UNCHANGED <<consentActive, runState, capturedVersion, published, publishedWhileDisallowed>>

\* User disables Gmail triage consent (setMailSuggestions(false) bumps analysisVersion and clears consent).
UserRevokesConsent ==
    /\ consentActive
    /\ analysisVersion < 4
    /\ consentActive' = FALSE
    /\ analysisVersion' = analysisVersion + 1
    /\ UNCHANGED <<filterAllowed, runState, capturedVersion, published, publishedWhileDisallowed>>

\* Before publishing a decision, runIncomingEmail rechecks eligibility via readArrival("eligible") and consent.
PublishDecision ==
    /\ runState = "analyzing"
    /\ IF capturedVersion = analysisVersion /\ filterAllowed /\ consentActive
       THEN /\ published' = TRUE
            /\ publishedWhileDisallowed' = (~filterAllowed \/ ~consentActive)
       ELSE /\ published' = published
            /\ publishedWhileDisallowed' = publishedWhileDisallowed
    /\ runState' = "done"
    /\ UNCHANGED <<filterAllowed, consentActive, analysisVersion, capturedVersion>>

Next == StartRead \/ FinishRead \/ UserRestrictsFilter \/ UserRevokesConsent \/ PublishDecision
Spec == Init /\ [][Next]_vars

DisallowedNeverPublishes == ~publishedWhileDisallowed
====
