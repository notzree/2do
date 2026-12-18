# 2do

A personal planner built around the accepted task graph in [plan.md](./plan.md). A public React Worker serves the landing page, weekly notebook with a focused-day mode, and monthly calendar. Its service binding forwards same-origin API requests to a private Hono Worker. The API verifies the WorkOS AuthKit session and selects one SQLite-backed Durable Object per WorkOS user ID.

The agent panel opens on a durable main chat. Each side chat has its own Flue conversation and shares access to the same user's planner tools. Flue stores history in its conversation Durable Objects and automatically compacts older model context. The planner stores the side-chat directory in SQLite.

Track the prerequisites for Twodo’s first paying customer in the [first sale checklist](./docs/launch-checklist.md).

## Run locally

Use Node 24 from `.nvmrc`.

```sh
nvm install
npm ci
cp -n apps/api/.dev.vars.example apps/api/.dev.vars
npm run dev
```

Open http://localhost:5173 and select **Sign in**. If upgrading an existing checkout, replace `LOCAL_PLANNER=enabled` with `APP_ENV=development` in `apps/api/.dev.vars`. Development uses one shared planner on loopback hosts. Production is the default and requires a valid WorkOS session. Local state persists between dev-server restarts.

`npm run typecheck` generates API binding types from the checked-in Wrangler config and `.dev.vars.example`. Local and CI typechecks use the same inputs even when your private `.dev.vars` contains extra bindings.

Local inference uses your Cloudflare account through the API Worker's remote `AI` binding. SQLite and R2 use local storage. From `apps/api`, run `npx wrangler whoami` to check which account the dev server can use. If you need to sign in, run `npx wrangler login` there and restart `npm run dev` from the repository root. Enable **Nutrition** under **Settings → Plugins**, then capture `/task Have dinner at Nuri Village`. A winning Clef match adds the Meal chip while you keep typing. [Cloudflare local binding behavior](https://developers.cloudflare.com/workers/local-development/#remote-bindings)

Week is the default planner view. With the default bindings, `g w` opens Week, `g c` opens Month, and `g d` advances one day. Use `j` and `k` to focus tasks, `h` and `l` to fold and unfold subtasks, `o` to add a task, and `x` to toggle completion. Completing a task finishes all nested subtasks, including cancelled ones. Reopening only changes the parent. Right-click a task, long press it, or use `Shift+F10` to open its menu. Change its status, set a reminder, comment, or move a single-day task to another day or Backlog. Press `Shift+x` in Normal mode to cancel or reopen the focused task. Press `?` for your current shortcuts.

In Normal mode, `j` and `k` traverse text, embedded tasks, and scheduled rows across day boundaries. `/link task` places another reference to an existing task. Pressing `dd` on a task deletes that task by ID throughout the planner, including notebook links and graph embeds on other days. Separate tasks can share a title. On prose or a graph block, `dd` removes the selected notebook block and `u` restores it.

Type `/ta` in a day of Week and press Space, Tab, or Enter to complete `/task `. Use the arrow keys or Ctrl-n / Ctrl-p to choose another suggestion. Escape dismisses suggestions and keeps what you typed. Write the task and press Enter. The row appears immediately and the caret moves to the next paragraph while the page saves. Click a Week task title to rename it in place. With Vim shortcuts enabled, use `i` or `Shift+I` to edit from the start of a task title and `a` or `Shift+A` to append. Enter saves the title and Escape cancels. In prose, `Shift+I` starts at the first nonblank character and `Shift+A` appends at the end of the block. Use `Ctrl+]` or the expand icon to open the task on its own page. **Copy link** preserves the task and planner view. **Back**, Escape or the browser Back button returns to your previous view. Notebook captures show the original wording even after a title edit.

`/note` switches the current block to a paragraph. Enabled plugins can also contribute capture commands. With Nutrition enabled, `/meal Bibimbap with friends` saves the task and your Meal selection together.

Open an existing task and choose **Classify task** or **Recheck types** to run Clef on demand. The inspector records when Clef checked and which enabled types matched. A completed check with zero matches appears in Activity. The Commands button or ⌘K / Ctrl+K opens notebook commands and task search.

Use `/agent` for the main chat and `/side` for a new side chat. Press Enter on the command to open its sidebar composer, or press Space, write your message inline, and press Enter to send. The first message names a side chat. Press `g a` or choose **Agents** in the notebook sidebar to open the Agents workspace. Press `g q` or choose **Quick chat** to open the current conversation beside the notebook.

Set your default chat model in **Settings → Agent**. The model picker below the message field overrides it for that conversation. Choose **Default** to follow your workspace preference again.

On a task page, click its title to rename it. Use `⌘ Enter` or `Ctrl+Enter` to save a description. Choose **Edit task** for dates, effort and parent, or **Dependencies** to add prerequisites. **Graph** follows prerequisites from top to bottom across dates. A task's optional `parentId` controls its place in the outline. Deleting a parent promotes its direct children one level.

In Week, **Backlog** or `g u` opens unassigned work beside the notebook. Select tasks to assign them to a date together or choose **Find time**. The clock beside each day heading previews available work sessions around busy events, prerequisites and deadlines. Applying a preview saves the sessions. Pin a session to keep its time during replanning.

Use the bell beside a task or event, or press `r` with Vim shortcuts enabled. Choose a preset or a custom time. The picker shows the delivery time on your device, including any shift for quiet hours. Start and deadline options appear when the item has those dates. A new time replaces the item reminder. **Mute** suppresses its automatic reminder and **Use default** restores the settings under **Notifications**. **Add another** creates a separate alert that you can pause independently.

With Workers AI configured, notebook captures can extract recurrence, an explicit reminder, meeting details, study intent and named prerequisites. For example, `/event Design review every Tuesday at 10am in Room Cedar. Remind me 15 minutes before.` The inspector supports editing an occurrence, changing the series, skipping, and stopping. A task can also repeat after completion.

**Overview** (`g v`) starts with **Up next**, the reason each task is ready, blockers, your next timed event and any pending email reviews. **Tune** lets you set today’s focus, review what twodo has learned from your optional comparisons, pause questions, or reset those preferences. [How priorities work](docs/priority-ranking.md) explains how deadlines, available time and your choices shape the order. **Plan with AI** prepares a question in Quick chat. Send it to request deeper planning. The activity section shows the selected week or month, contributing records, daily goals and enabled plugin metrics. Recorded Fitbit steps and daily average heart rate require the activity option in Connections. Missed-deadline history starts when tracking is installed in the planner. Copilot can read Overview, retrieve a calendar range, find backlog tasks and propose the same work sessions as the notebook.

Scroll up or down in Week to cross week boundaries. **On this page** scrolls independently through dates without fetching tasks. Select a day to jump there or open the month above the list. Opening the notebook requests the visible week and keeps at most three weeks mounted. Use the filter menu in Week or Month to combine tags, goals and plugin types. Try `/task Study databases tomorrow for 30 minutes #School`. Add or correct tags on the task page. Use **Supports goal** to link work as a contribution or a completion condition.

Tag gym sessions `Gym` and leg sessions both `Gym` and `Legs`. Select **Legs** in Overview to compare actual logged minutes when each group has at least two measurements. Open the records to inspect or correct the evidence. See [daily planning and model routing](docs/daily-planner.md) for the ranking rules, routing objective, evaluations and data bounds.

## Habits

Press `g r` or open **Habits** in the sidebar. Try `Gym every Monday, Wednesday and Friday at 6 pm for 45 minutes, remind me 15 minutes before #Training`. Press Enter to review the first date, days, time and reminder. Edit any field or link a goal before choosing **Create habit**. **New habit** also lets you pick days manually without a model call for the preview.

Scheduled repeating tasks appear in **Habits** and **Week**. Completing or skipping a date changes just that task. Unfinished repeats stay on their original day. Expand **History** to correct a check-in or end future repeats. The 28-day history distinguishes explicit skips from days with no completion recorded. Calendar events, deadline-only repeats and tasks that repeat after completion stay in the regular planner.

Copilot can use `readHabits` for a 28-day summary and request `detail=daily` with a `seriesId` to inspect individual dates. Run `node --experimental-transform-types apps/api/evals/habits.mjs` to check synthetic examples against live Clef 2 and Clairic using the API workspace’s Cloudflare profile.

## Google connectors

Open **Settings → Connections** for proactive Gmail updates in Main, Google Calendar sync, Fitbit recovery in Week and Month, and workout tracking in completed todos. Main can search historical email on explicit request when Gmail MCP is configured. Publish individual scheduled events from their inspector. [OAuth, webhook setup and sync behavior](docs/google-connectors.md)

## Planner API

The [OpenAPI 3.1 specification](./apps/api/openapi.json) is ready for client generation. The running Worker serves the same document at `GET /api/openapi.json`. Run `npm run openapi` after changing a contract. CI checks for drift.

| Operation | Endpoint |
| --- | --- |
| Read the accepted plan, including revision, tasks in topological order, and direct edges | `GET /api/tasks` |
| Search tasks by title, completion, calendar day or overlapping interval, with cursor pagination | `POST /api/tasks/search` |
| Create a task, event or milestone | `POST /api/tasks` |
| Read, patch or delete a task | `GET / PATCH / DELETE /api/tasks/{id}` |
| Traverse all prerequisites or dependents | `GET /api/tasks/{id}/traverse/{ancestors\|descendants}` |
| Add or remove a direct prerequisite | `PUT / DELETE /api/dependencies/{from}/{to}` |
| Check the API | `GET /api/health` |

Task PATCH requests require the task’s current `revision` plus the fields to change. A stale revision returns 409. Read the task again and compare the fields you intend to change before retrying. A day-page save also checks its revision. Retrying the same document and embedded task commands after a lost response returns the saved page. Changing the embedded tasks on that retry returns 409.

Flue accepts messages at `POST /api/agents/copilot/me` for the main chat and `POST /api/agents/copilot/{id}` for a registered side chat. Both return a `202` receipt and support reading history or following the updates stream. The authenticated planner exposes `GET /api/chats` and idempotent `PUT /api/chats/{id}` for the side-chat directory.

Planner tables are defined in `apps/api/src/db/schema.ts`. After editing the schema, run `npm run db:generate -w @2do/api` and commit the changes under `apps/api/drizzle/`, including the SQL, snapshots, journal and generated `migrations.js` manifest. Review the generated SQL against a populated database before committing. CI runs generation again to catch drift. Add a forward migration for a released schema change. Each planner applies pending migrations before serving requests. The initial migration expects an empty planner database. It creates the current tables, indexes and initial revision in one transaction.

For an existing lunch event, submit a task like this to `POST /api/tasks`. Replace the example anchor with the event ID.

```json
{
  "title": "Prepare lunch",
  "durationMinutes": 20,
  "placement": { "side": "before", "anchor": "b8c58fd3-6aa1-4a98-bfec-dafec4419d0b" }
}
```

An edge `A → B` means A must finish before B can start. Inserting X **before** B moves every immediate incoming edge to X and adds `X → B`. Inserting X **after** A moves every immediate outgoing edge to X and adds `A → X`. Use the dependency endpoint to add a single constraint while preserving the other edges. An attempted cycle returns 409. A missing anchor returns 404. Failed edits roll back the task, edges and revision together. Deleting a task removes its incident edges. Repeating an edge addition or removal preserves the revision.

Task schedules support a floating calendar date, a fixed interval, a flexible window or an unscheduled task. Intervals use ISO timestamps with offsets and exclusive ends. The client projects them onto the viewer's local calendar. From an open fixed-time task, **Propose new time** sends a before/after diff to **Agent Inbox**. Copilot can propose a move through the same inbox. Acceptance updates the schedule. Recent decisions offers Undo while the task remains at its accepted revision.

### Task plugins

To build a plugin, follow the [agent authoring guide](apps/api/src/plugins/AGENTS.md). The [workflow design](docs/plugin-workflows.md) explains state transitions, period reports and daily goals.

Open **Settings → Plugins** to inspect a plugin's types, fields, commands and metrics before enabling it. With Nutrition enabled, capture a meal and complete it. In the task inspector, **Estimate nutrients** accepts a meal photo, a note such as “I ate half this bowl,” or both. It also uses any saved foods. The photo goes to the vision model when you submit the estimate. Review the suggested values and choose **Confirm meal** to record the consumption day and nutrients. You can also enter foods and confirm values manually. **Correct meal** updates an existing entry. Reopening the task or changing its foods retracts the logged totals until you confirm again.

Set the reporting time zone and create a target in **Settings → Goals**. Open the month calendar's **Reports** view for daily, weekly and monthly totals and goal outcomes. A missing nutrient contributes unknown coverage. An explicitly logged zero counts as a measured value.

### Goals and task plugins

Capture `/goal Feel ready for interviews` in the notebook or choose **Goals → New goal**. Add a target date or next check-in when useful. A goal can link to several tasks and a task can support several goals. **Contributes** records work toward the goal. **Completes goal** makes the goal satisfied while that task is complete. You can also mark a goal achieved manually. Choose **Measured target** to track a threshold, unit, and number of qualifying results. From the goal, add supporting tasks and record results against them. Recording another score against the same task corrects its result. During notebook task capture, **Supports goal** links the new task on save. Copilot can help turn an aspiration into a measurable goal.

Enable the plugins you want under **Settings → Plugins**.

| Plugin | Capture | Logging and goal rules |
| --- | --- | --- |
| Fitness | `/activity`, `/workout`, `/cardio`, `/sport` | Record actual activity, minutes and optional distance. Track sessions per Monday–Sunday week or a distance and time reached on one run. |
| Budgeting | `/expense` | Confirm the amount, currency and payment date. Set a monthly spending-limit goal in CAD, USD, EUR, GBP or JPY. Corrections replace the original payment. |
| Productivity | `/work`, `/deadline`, `/meeting` | Record focus minutes and weekly sessions, link deliverables to cutoff events, and capture meetings with an optional agenda and join link. |
| Nutrition | `/meal` | Confirm meal intake and track existing daily metric targets. |

Capture `/event ABC final Friday 9am–noon` for a calendar commitment. For example, `Draft proposal Thursday 2–3pm, due Friday 5pm` can have a scheduled work block and a distinct due marker. `/deadline Submit Lab 3 Friday` creates a date-only deadline. Choose **Edit event → Due by** to move the cutoff. In **Edit task**, choose its deadline event or enter an independent due date. Estimated effort and the first and last scheduled days can be set independently. Confirmed session and payment logs support corrections and removal, independently of planned duration or price.

Core goals are available at `/api/planner-goals`. The existing `/api/goals` daily metric API retains its target history and maps each target to the same core goal ID. Use `npm run eval:plugins -w @2do/api` to run the labeled synthetic Clef evaluation with the Cloudflare CLI.

Enable Nutrition under **Settings → Plugins**. Create or rename a task to classify it in the background, or add Meal manually in the inspector. A matching Week row shows a Meal chip. Complete the task to make the optional foods hint available. Expand the hint with the pointer or `e` on the selected task, then enter foods or skip the prompt. Saved foods appear on the row. The inspector can restore skipped hints.

Task subtypes are plugin-owned records attached to the same task ID. The API enables Nutrition with `PUT /api/task-plugins/nutrition` and `{"enabled":true}`. Read `GET /api/tasks/{id}/details` for subtype data and classification status. A Meal match starts with empty data. Use `PUT /api/tasks/{id}/subtypes/nutrition.meal` with its current `revision` and `{"foods":["Bibimbap"]}` in `data` to record what you ate. Use a null revision to attach a subtype for the first time, or null data to reject a subtype. The details response includes the revision of rejected entries so they can be reattached explicitly.

Task creation asks Workers AI Clairic for typed dates, clock times, deadlines, and durations from the title or full notebook capture. Saving continues without inferred fields if the model is unavailable. For example, `/task Dinner at 7pm for 45 minutes: salmon and rice` starts at 7pm on the notebook day in the capture timezone. A date such as “tomorrow” uses the local capture date. A start time alone gets a one-hour calendar block and leaves the duration field empty. Explicit task fields take priority. A rename can fill a missing duration or add a clock time to an unscheduled or all-day task. The original wording stays intact.

With Workers AI enabled, ordinary captures are queued after the initial save. Clef 2 evaluates enabled subtype rules, planning intents and possible existing tags together. Clairic fills missing fields on the selected subtype and reads timing or checklist structure when the decision scores warrant it. Explicit choices win. The inspector and notebook summaries refresh while inference is pending. Nutrient estimation and log confirmation remain separate workflow actions.

The planner accepts any `CoreClassifier`. The Workers AI adapter groups up to 64 questions about one capture. `TASK_CLASSIFICATION_BATCH_SIZE` controls the number of tasks a planner alarm can claim (default 8). The highest eligible subtype score strictly above 0.5 wins. Equal scores use registration order. Each task gets its own result and retry. Automatic matches are title-bound. Manual entries and rejections survive reclassification.

Run `npm run eval:meal -w @2do/api` with an authenticated `cf` CLI to score 24 synthetic meal and errand entries using the production prompt and adapter. The report lists each probability, missed meals and false positives at the plugin’s cutoff.

### Local MCP server

Run `npm run mcp:build` from the repo root to generate and compile the stdio server. Keep `npm run dev` running with the local planner enabled as described above. Add the following entry to your MCP client, replacing the placeholder with your absolute checkout path.

```json
{
  "mcpServers": {
    "2do": {
      "command": "node",
      "args": ["/absolute/path/to/2do/.generated/mcp/build/index.js"],
      "env": {
        "API_BASE_URL": "http://127.0.0.1:5174",
        "MCP_ALLOW_MISSING_CREDENTIALS": "true"
      }
    }
  }
}
```

The loopback API accepts requests without an Access cookie when `APP_ENV=development`. The client setting above lets the generated server make those requests. Call `listTasks` to read the same plan as the local UI.

Planner reads, reviewed changes, reminders, inbox interactions and selected Google operations can opt into MCP. Set `"x-mcp": true` on the Hono route and register the effects of mutations in the agent approval policy. Run `npm run openapi` to refresh the API document, browser types, and Worker tool catalog. CI checks all three for drift. Interactive Copilot mounts a smaller [default planner catalog](apps/api/src/mcp/copilot-catalog.ts). Add a generated tool to that list when it belongs in the default chat workflow. The private `readDayPlanningContext` tool returns a page of local-day commitments, open work, and unfinished prerequisites. Flue uses the authenticated conversation to select the planner. Flue tracing excludes content, and Copilot requests disable AI Gateway log collection and caching. Account-level Logpush exports have separate controls.

For external stdio clients, run `npm run mcp:build` and restart the client connection. This regenerates both catalogs and replaces the build in `.generated/mcp`.

### Agent Inbox and reminders

Ordinary todos captured in chat go on the local day of the request. Ask for a different day or the backlog to override the default. When scheduling a timed event, Copilot asks for a missing start time.

Open **Agents** for Main chat, Needs attention, All activity, side chats and archived objectives. Every fresh chat can search active workspace proposals and link an existing decision by ID. Open a queue row to review its saved diff or answer its question. The record survives its originating chat. Use **Continue in side chat** to branch from a Main exchange, **@** to reference other conversations for a turn, and **Report back to Main** in conversation settings to publish a milestone. Use **Settings → Agents** for approval rules, daily briefs and scheduled routines. **Settings → Notifications** controls item defaults, quiet hours and device delivery.

Tell Copilot “Remember that I prefer deep work before noon” to save a preference for Main and side chats. Use **Settings → Agents → Memory** to inspect, edit, or forget saved preferences. Enable automatic memory there to save clear standing preferences from new chat messages. Conversation history is managed separately.

The planner alarm handles time-based reminders even with no open browser. Web Push requires `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY` and `WEB_PUSH_SUBJECT` on the API Worker, plus a browser subscription. The application can still deliver in-app notices with push disabled. Calendar and Gmail setup is documented in the [connector guide](docs/google-connectors.md). The [implementation plan](docs/agent-overhaul.md) records file ownership, integration order and release scenarios.

### Copilot evaluations

Run `npm run eval:copilot -w @2do/api` for a local smoke check without a remote AI binding. With Wrangler authenticated to Workers AI, pass `-- --live` for the full live suite or `-- --case memory` for a single live case. Live evaluations use synthetic data and count toward the connected account's AI usage. Use `-- --case planning --catalog core` and `-- --case planning --catalog full` to compare tool selection and token usage. Use `-- --case cache` to report cached tokens across two turns in the same conversation.

Worker logs record one `agent_inference_usage` event per reported model call. It includes uncached input, cached input, cache writes, and output counts with the submission ID, agent, model, and environment. Flue sends session affinity to Workers AI for automatic prefix caching on eligible models. AI Gateway's complete-response cache stays bypassed. Each conversation keeps its tool profile and checks turn permissions at invocation. Register new interactive tools at the end of `appendedToolNames` in the Copilot catalog to preserve the order of existing model-facing schemas.

### Code layout

- `apps/api/src/interfaces/` contains runtime-neutral Zod schemas, derived TypeScript types, the graph read contract and the injected database interface. The web client imports the plan schemas through `@2do/api/plan`.
- `routes/` owns HTTP parsing, response mapping and the OpenAPI contract. `core/` owns graph operations and transaction boundaries. `agents/` holds the Flue agent, mounted from `src/app.ts` behind the Access check.
- `db/` contains the SQLite schema and task repositories. `user-planner.ts` connects the repository, planner and routes inside each object. `plugins/` contains plugin definitions, including Nutrition.

## Auditing state machines with EveryState

Use this workflow when a feature changes who owns state or when a write can race with a retry, acknowledgement, reconnect, alarm, or another editor. Start from the repository root with Node 24, `npm ci`, and Python 3. The [machine map](formal/everystate/MACHINES.md) links each protocol to its TLA+ model. The [audit report](formal/everystate/README.md) has the runtime witnesses and Chrome fixture instructions.

### Rerun the existing checks

```sh
npm exec --yes --package=everystate@0.4.2 -c '
  set -e
  python3 formal/everystate/check.py
  python3 formal/everystate/controls.py
  python3 formal/everystate/progress.py
  python3 formal/everystate/conformance.py
  everystate -json formal/everystate/ui/Bindings.tla
'
```

`check.py` checks each guarantee independently. The controls replay historical bugs to confirm the checks still catch them. The progress probes check whether work eventually finishes under their stated assumptions. Conformance replays recorded browser events. After changing the browser protocol, capture fresh events with the [Chrome fixture](formal/everystate/README.md#rerun) before running conformance.

### Extend the audit for a new feature

1. **Find the state and its writers.** Run `node formal/everystate/inventory.mjs` followed by `node formal/everystate/ui/map.mjs`. Review the changed rows in `inventory.tsv` and `state-sites.tsv` under `formal/everystate/`. Trace a user action across the browser, Worker, durable storage, and any provider it calls. If a new source directory falls outside the inventory script’s filters, extend them.
2. **Model a promise that matters to a user.** For example, if a tab receives notebook revision 2 while its save is pending, the later acknowledgement of revision 1 must preserve revision 2. Write an action for each step that can interleave, including interrupts and retries. Record which writes commit together, the bounds on actors or retries, and any fairness assumption. The [notebook model](formal/everystate/models/NotebookReadOrdering.tla) shows this pattern.
3. **Register and run the model.** Add or update the paired `.tla` and `.cfg` files in `formal/everystate/models/` and the source paths, invariants, and temporal properties in [catalog.json](formal/everystate/catalog.json). Run a single case with `npm exec --yes --package=everystate@0.4.2 -- everystate -json formal/everystate/models/NotebookReadOrdering.tla`, substituting your model name.
4. **Replay a counterexample in the implementation.** Turn the shortest failing trace into a regression test using synthetic data. For the notebook example, delay the PUT response, deliver the newer GET, release the PUT, and assert the final revision in both the editor and its cache. If the runtime prevents a modeled interleaving, correct the model. For a confirmed bug, preserve the failing model and add a before/after case to the controls.
5. **Verify the integrated tree.** When work is split among agents, assign each source file one owner. After all changes land locally, rerun the model checks, affected witnesses, `npm test`, `npm run typecheck`, `npm run openapi:check`, and `npm run build`. For an intentional catalog change, use `check.py --record` to write the new passing baseline, then rerun without the flag. Commit the source fix, regression test, models, and refreshed evidence together. Record the audited source hashes and bounds in the snapshot and update the machine map.

## WorkOS sign-in and deployment

The public web Worker sends planner pages and API requests to the private API Worker for session verification. AuthKit owns hosted sign-in and sign-up. The API handles the PKCE callback, seals the session in an HTTP-only cookie, rotates it on refresh and signs out through WorkOS. Each WorkOS user starts with a fresh planner. The landing page and privacy policy are public. Google connector callbacks and webhook verification retain their own configuration.

| Setting | Local AuthKit | Production |
| --- | --- | --- |
| WorkOS application | twodo Staging | twodo Production |
| Default redirect URI | `http://localhost:5173/auth/callback` | `https://twodo.dev/auth/callback` |
| Default logout URI | `http://localhost:5173/` | `https://twodo.dev/` |
| `WORKOS_CLIENT_ID` | Staging client ID | Production client ID |
| `WORKOS_COOKIE_PASSWORD` | Random secret of at least 32 characters | Separate, persistent Worker secret |
| `WORKOS_API_KEY` | Staging API key for confidential-client mode | Optional production Worker secret for confidential-client mode |

For local hosted sign-in, put the `WORKOS_CLIENT_ID` and `WORKOS_API_KEY` from the root `.env.local` into `apps/api/.dev.vars`. Set `APP_ENV=development`, the local `WORKOS_REDIRECT_URI` above, and a `WORKOS_COOKIE_PASSWORD` generated with `openssl rand -hex 32`. Run `npm run dev` from the repository root. With the client ID configured, loopback requests require real sign-in. The default token issuer is `https://api.workos.com/user_management/<clientId>`. Configure the API Worker's `WORKOS_ISSUER` if the WorkOS environment uses a different issuer. [WorkOS session documentation](https://workos.com/docs/authkit/sessions)

For production, configure `CLOUDFLARE_ACCOUNT_ID`, `PLANNER_HOSTNAME` and `WORKOS_CLIENT_ID` as variables in GitHub’s **production** environment and `CLOUDFLARE_API_TOKEN` as its deployment secret. Store `WORKOS_COOKIE_PASSWORD` as a GitHub **production** environment secret. The workflow uploads it with the API version. Enable the intended self-service sign-in methods in the WorkOS Production environment and register the production URLs above. Both Workers disable workers.dev and preview URLs.

Pull requests run contract checks, type checks, tests, both builds and Terraform validation. Merging to main deploys the API and web Workers. During cutover, keep the existing Cloudflare Access gate in place until the new Workers serve a verified WorkOS session on `/app` and `/api/tasks`. With the original private Terraform state, run `terraform -chdir=infra/access plan -out=access.plan` and verify it removes only the planner Access application and its reusable policy. Run `terraform -chdir=infra/access apply access.plan` to retire them. Check a fresh browser session reaches AuthKit directly and a second WorkOS login reopens the same planner.

The project Codex MCP entry lives in `.codex/config.toml`. From a trusted checkout, run `codex mcp login workos` for dashboard authorization. A new Codex session can then use the WorkOS management tools. [WorkOS MCP setup](https://workos.com/docs/mcp)

Both jobs use GitHub-hosted Ubuntu while this repository is personally owned. For an organization-owned repository they use `blacksmith-2vcpu-ubuntu-2404`. Enable the repository in the organization's [Blacksmith GitHub integration](https://docs.blacksmith.sh/introduction/quickstart) before running the workflow there.

To verify a live deployment, open the root in a signed-out browser, sign in, add a task, and check it in all three planner views. In a separate browser session, sign in to WorkOS with a new account and verify that its planner starts empty.

```sh
npm run openapi:check
npm run typecheck
npm test
npm run build
```
