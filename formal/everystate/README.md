# 2do state-machine repairs

The [classification queue audit](CLASSIFICATION.md) adds eight bounded models, a workerd conformance trace, failure controls, and a before/after performance measurement. The current catalog has 76 models. The figures below describe the original audit.

All 18 defects in the [original audit](AUDIT.md) are fixed in the local working tree. After the three implementation agents completed their work, EveryState 0.4.2 passed **173 of 173 checks across 68 behavioral models**. The 20 original failed checks still produce counterexamples when run on the saved pre-fix models. Two pairs originally described different effects of the same defect.

## Fixes and regression evidence

Numbers follow the user-facing findings list. Links open the model for the changed protocol.

| # | Repair | Verification |
|---|---|---|
| 1 | Normalize empty attributes on Yjs text marks before strict notebook validation. Bold, italic and underline survive projection. | Real Chrome formatting, workerd paragraph reads and [RichTextRoundTrip](models/RichTextRoundTrip.tla). A separate regression also verifies formatted emoji through reconnect. |
| 2 | Install the collaboration schema during Durable Object startup, outside request and agent-preview transactions. | A missing paragraph read followed by a successful open on the same warm object. [RoomInitialization](models/RoomInitialization.tla) |
| 3 | Retain the highest observed day revision while a PUT is in flight. A late acknowledgement preserves the latest server read and cache. Concurrent local typing remains available as a conflict draft. | Real DayBuffer with reversed GET/PUT completion and additional local typing. [NotebookReadOrdering](models/NotebookReadOrdering.tla) |
| 4 | Clear the shared task input only if its edit generation still matches the submission. | Real Chrome with a delayed POST. [SharedTaskComposer](models/SharedTaskComposer.tla) |
| 5 | Give each mounted editor one socket owner, serialize reconnect probes and ignore callbacks from retired sockets. Cache restoration only restores data. | Delayed IndexedDB, an online event and unmount. [SocketBootstrap](models/SocketBootstrap.tla) |
| 6 | Connect independently of cache hydration. A denied or stalled cache surfaces an offline-backup warning and the online editor remains usable. Existing offline Yjs data is read using its original IndexedDB format. | Chrome with denied storage and an additional offline edit/close/reopen check. [PersistenceBoot](models/PersistenceBoot.tla) |
| 7 | Require an existing room during the session probe, including for the owner. | Both probe and upgrade return 404 for a missing room. [SharedSession](models/SharedSession.tla) |
| 8 | Record scoped title invalidations with committed task/goal updates. The editor refreshes on the hint or handshake and cancels obsolete reads. | Multiple live editors, real task rename, and an agent preview that emits no invalidation until commit. [RefLabels](models/RefLabels.tla) |
| 9 | Retry transient reference reads with backoff and connectivity recovery. Permanent failures expose the error and a retry control. | Chrome with a deliberately interrupted first reference request. [ReferenceFetch](models/ReferenceFetch.tla) |
| 10 | Forward local Yjs awareness renewals, including equal-state updates, to authenticated peers. | Two real Chrome profiles retained a stationary cursor beyond the old expiry. [CursorPresence](models/CursorPresence.tla) |
| 11 | Persist the chat admission key, original message and context scope before sending. A retry uses the same payload across a reload. Hand off to the receipt journal on acknowledgement. A tab that cannot persist the admission shows an error before transmitting. | Actual send path with an accepting transport that loses its reply. [AdmissionJournal](models/AdmissionJournal.tla) |
| 12 | Treat a withdrawal whose task no longer exists as informational. | Approve the commitment, delete its task, then deliver and replay its withdrawal. [MailWithdrawal](models/MailWithdrawal.tla) |
| 13 | Persist the desired tracking state and its wake before cross-object propagation. Health sync acknowledges the planner epoch before importing workouts. | Inject an interruption before the planner write, then run successful sync and check the task in real planner SQLite. [HealthTracking](models/HealthTracking.tla) |
| 14 | Derive effective recovery and tracking switches from the actual scopes, including for older partial grants. | Sleep-only consent enables recovery with tracking off. [HealthTracking](models/HealthTracking.tla) |
| 15 | Check proposal expiration before accepting a new revision request while preserving idempotent replay. | Submit a decision after its deadline and before alarm delivery. [ProposalDeadline](models/ProposalDeadline.tla) |
| 16 | Consume a typed stop command at submission. Its asynchronous acknowledgement cannot clear the next message. | Actual JSX submit and change handlers with a delayed abort. [ChatAbortDraft](models/ChatAbortDraft.tla) |
| 17 | Rekey devices in place and preserve both push queues across endpoint alias migration. Revalidate in-flight send results against the current subscription. | Workerd SQLite with pending deliveries and a stale provider response. [DevicePush](models/DevicePush.tla) |
| 18 | Store independently changed preference fields under separate keys. Retain the legacy flat JSON mirror and read older saved settings. Keyboard bindings remain one validated mapping. | Two real Zustand stores change different fields before a storage event. [PreferenceMerge](models/PreferenceMerge.tla) |

## Final checks

- **20 pre-fix failures reproduced and all 20 matching fixed checks passed.** Six older scheduler repairs and three deliberate guard mutations were also checked, for **58 comparison verdicts**. [Controls](controls.json)
- **All six fair-progress probes passed.** The graph analysis inspected the reachable states of all 68 models. Completed jobs and other deliberate terminal states are allowed. [Progress results](progress.json)
- **All three freshly recorded browser traces conformed**, both to their model and to the repaired invariant. These traces cover task-draft retention, title invalidation, and cursor renewal. [Traces](traces) · [Conformance results](conformance.json)
- **198 API tests and 151 web tests passed** in the product suites. Separate regression fixtures passed 16 Worker/connector cases, four client cases, six Chrome scenarios, and the chat abort handler check. TypeScript, production builds and the OpenAPI contract check passed. [Regression fixtures](witnesses)
- The separate structural React model passed across 109 `useState` bindings. It maps value shapes and setter sites. The behavioral models check the ordering properties. [React binding map](ui/bindings.tsv)

The 173 checks establish the stated properties at the modeled bounds. The progress checks assume an active editor, fair scheduling and eventual delivery or provider recovery as specified in the individual probes. Google and Flue failure schedules used synthetic responses. The local browser and Worker tests did not exercise production accounts. Source files and hashes are in the [inventory](inventory.tsv), with [state and transition sites](state-sites.tsv), a [model-by-model map](MACHINES.md), [checker output](results.json), and the [verification snapshot](snapshot.json).

## Rerun

From the project root with app dependencies installed:

```sh
npm exec --yes --package=everystate@0.4.2 -c 'python3 formal/everystate/check.py'
npm exec --yes --package=everystate@0.4.2 -c 'python3 formal/everystate/controls.py'
npm exec --yes --package=everystate@0.4.2 -c 'python3 formal/everystate/progress.py'
npm exec --yes --package=everystate@0.4.2 -c 'python3 formal/everystate/conformance.py'
npm exec --yes --package=everystate@0.4.2 -c 'everystate -json formal/everystate/ui/Bindings.tla'
node_modules/.bin/vp test run --config formal/everystate/witnesses/worker.config.mts
node_modules/.bin/vp test run --config formal/everystate/witnesses/client.config.mts
node formal/everystate/witnesses/chat-abort.mjs
```

To produce fresh Chrome traces, run `npm run build` and then `AUDIT_TRACE_DIR="$PWD/formal/everystate/traces" python3 formal/everystate/witnesses/browser-fixture.py`. Set `CHROME_PATH` and `PLAYWRIGHT_MODULE` if Chrome or Playwright Core is outside the default locations. The fixture starts two disposable Workers on loopback and shuts them down after the run. Run the conformance command again to check the new recordings.
