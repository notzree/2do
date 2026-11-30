---- MODULE TaskGraph ----
EXTENDS Naturals, FiniteSets
\* Three labeled tasks. Any directed edge; detect paths at the three-node bound. Removal drops incident edges.
VARIABLES nodes, edges
vars == <<nodes, edges>>

Init ==
    /\ nodes = {1,2,3}
    /\ edges = {}

TypeOK ==
    /\ nodes \in SUBSET {1,2,3}
    /\ edges \in SUBSET ({1,2,3} \X {1,2,3})

\* Planner.setDependency checks reverse reachability before linking.
Link(x,y) == /\ x # y /\ <<y,x>> \notin edges
             /\ ~ (\E z \in nodes: <<y,z>> \in edges /\ <<z,x>> \in edges)
             /\ edges' = edges \cup {<<x,y>>} /\ UNCHANGED nodes
Unlink(x,y) == /\ edges' = edges \ {<<x,y>>} /\ UNCHANGED nodes
\* Planner.remove and SQLite foreign keys remove incident edges in one transaction.
Remove(x) == /\ nodes' = nodes \ {x}
             /\ edges' = {e \in edges: e[1] # x /\ e[2] # x}
Next == (\E x,y \in nodes: Link(x,y) \/ Unlink(x,y)) \/ (\E x \in nodes: Remove(x))
Spec == Init /\ [][Next]_vars

NoSelfEdges == \A x \in nodes: <<x,x>> \notin edges
NoTwoCycle == \A x,y \in nodes: <<x,y>> \in edges => <<y,x>> \notin edges
NoThreeCycle == \A x,y,z \in nodes: ~(<<x,y>> \in edges /\ <<y,z>> \in edges /\ <<z,x>> \in edges)
NoDangling == edges \subseteq (nodes \X nodes)
====
