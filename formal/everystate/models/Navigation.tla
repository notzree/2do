---- MODULE Navigation ----
EXTENDS Naturals, FiniteSets
\* Sidebar/day/agent modal with browser history. Lightweight view-level projection; focus layout, DOM and actual URLs are not fully modeled.
VARIABLES view, back, overlay
vars == <<view, back, overlay>>

Init ==
    /\ view = "week"
    /\ back = "week"
    /\ overlay = FALSE

TypeOK ==
    /\ view \in {"week", "month", "day", "agents"}
    /\ back \in {"week", "month", "day"}
    /\ overlay \in BOOLEAN

\* planner navigation changes view.
Week ==
    /\ view#"agents"
    /\ view' = ("week")
    /\ UNCHANGED <<back, overlay>>

\* planner calendar route.
Month ==
    /\ view#"agents"
    /\ view' = ("month")
    /\ UNCHANGED <<back, overlay>>

\* Open single day from notebook.
Focus ==
    /\ view#"agents"
    /\ view' = ("day")
    /\ UNCHANGED <<back, overlay>>

\* openAgents stores return path in history state.
Agents ==
    /\ view#"agents"
    /\ back' = (view)
    /\ view' = ("agents")
    /\ UNCHANGED <<overlay>>

\* notebook return route, with fallback.
Back ==
    /\ view="agents"
    /\ view' = (back)
    /\ overlay' = (FALSE)
    /\ UNCHANGED <<back>>

\* Named settings/editor panels open or dismiss.
Panel ==
    /\ TRUE
    /\ overlay' = (~overlay)
    /\ UNCHANGED <<view, back>>

Next == Week \/ Month \/ Focus \/ Agents \/ Back \/ Panel
Spec == Init /\ [][Next]_vars

AgentReturnIsPlanner == view="agents" => back \in {"week","month","day"}
====
