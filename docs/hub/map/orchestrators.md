# Orchestrators

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.
>
> The section "Default model for a new orchestrator thread", and the rows that name `no_model`, cite fork
> `3435387e59`.

## What it is

An orchestrator is an ordinary T3 thread that a person designates for a role in a company workspace.
There are two roles:

- **Main orchestrator:** one per company workspace on this machine. It may live in a company project or in a No
  project (scratch) folder. It receives tasks the person takes and routes them.
- **Project orchestrator:** one per project of that company. It receives tasks for that project's repository.

Designation is a local record on the machine. Nothing about it is sent to the relay. The thread itself stays a
normal T3 thread: same composer, same provider session, same settle and archive actions. Designation adds
behaviour around it: it receives tasks on Take, it gets the company tools even in a No project folder (main only),
and it gets the memory and workflow-review features that belong to orchestrators.

Company personas (company-wide agents assumed by one person at a time) do not exist; see
[PRD-ORCH-personas](../prd/PRD-ORCH-personas.md).

## Parts

| Part                                 | Where                                                | What it does                                                                                                                                                     |
| ------------------------------------ | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Designation store                    | app server, `<stateDir>/banneret/orchestrators.json` | Holds `{ main, projects }` per workspace id [apps/server/src/banneret/OrchestratorState.ts:11-16] [apps/server/src/banneret/Workspaces.ts:21-25]                 |
| Selection service                    | app server, `Orchestrator.ts`                        | `get`, `set`, `ensure` under one process-wide lock [apps/server/src/banneret/Orchestrator.ts:116-191]                                                            |
| Designation cleaner                  | app server, `Orchestrator.ts`                        | Clears every role a thread holds when it is settled, archived or deleted [apps/server/src/banneret/Orchestrator.ts:41-55, 67-83]                                 |
| Task sender                          | app server, `Orchestrator.ts`                        | Sends a taken or handed-off task to the right orchestrator thread [apps/server/src/banneret/Orchestrator.ts:201-260]                                             |
| Thread-list marker                   | app server, `OrchestratorThreadList.ts`              | Adds `projectOrchestratorFor: <relay origin>` to designated threads in the upstream thread list tools [apps/server/src/banneret/OrchestratorThreadList.ts:28-50] |
| Company-thread check                 | app server, `agents/AgentRelays.ts`                  | Treats a designated No project main as a thread of that company [apps/server/src/banneret/agents/AgentRelays.ts:113-123]                                         |
| Role flags for memory, pause, skills | app server, `plugins/workspace.ts`                   | Computes `main` and `orchestrator` for a thread [apps/server/src/banneret/plugins/workspace.ts:20-31]                                                            |
| Web store                            | web, `orchestratorStore.ts`                          | Caches designations per machine and relay; runs the RPC; builds the thread-menu items [apps/web/src/banneret/orchestratorStore.ts:45-182]                        |
| Sidebar row                          | web, `EnterpriseSidebarRows.tsx`                     | "Main orchestrator" row above Today [apps/web/src/banneret/EnterpriseSidebarRows.tsx:107-127]                                                                    |
| Project marker                       | web, `OrchestratorMarker.tsx`                        | "Project orchestrator" beside a designated thread's title [apps/web/src/banneret/OrchestratorMarker.tsx:23-41]                                                   |
| RPC contract                         | contracts                                            | `leases.orchestrator`, payload `OrchestratorSelection`, result `OrchestratorDesignations` [packages/contracts/src/taskLeases.ts:14, 180-195, 207-210]            |

## Behaviour

### Designation slot (one per machine, per company workspace, per role)

The role key is `main`, or a project id for a project orchestrator. Persistent state is the JSON file. The web
keeps a cache only.

| State             | Event                                                                    | Next state      | Notes and source                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------ | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Empty             | `set` with a valid thread                                                | Designated(t)   | [Orchestrator.ts:153-167]                                                                                                                                                                |
| Designated(t)     | `set` with another valid thread u                                        | Designated(u)   | The old thread t is left as it was. It is not settled, archived or asked about [Orchestrator.ts:156-166]                                                                                 |
| Designated(t)     | `set` with `threadId: null` (Retire main, Demote project)                | Empty           | [Orchestrator.ts:157-158, 165] [orchestratorStore.ts:101]                                                                                                                                |
| Empty (main only) | `ensure`                                                                 | Designated(new) | Launches a new thread in the machine's scratch project, titled `<company display name> orchestrator` (`Company orchestrator` if the relay has no display name) [Orchestrator.ts:168-177] |
| Empty (main only) | `ensure` when the machine has no model                                   | Empty           | No thread is launched and nothing is saved. The error is `no_model` [apps/server/src/banneret/Orchestrator.ts:104-108]                                                                   |
| Designated(t)     | t settled, archived or deleted (by hand or by T3's automatic settlement) | Empty           | Every role t holds, in every workspace, is cleared [Orchestrator.ts:41-55, 71-77]                                                                                                        |
| Designated(t)     | any `get`, `set` or `ensure`, and t is no longer valid                   | Empty, saved    | Lazy check on read [Orchestrator.ts:149-152, 178-184]                                                                                                                                    |
| Any               | Restart                                                                  | same            | Read from the file. Nothing is in memory on the server [OrchestratorState.ts:17-23]                                                                                                      |

A thread is **valid** for a slot when all of these hold [Orchestrator.ts:134-148]:

- it exists and is not archived, deleted, settled, or marked "settled" by override;
- for `main`: it is in a scratch (No project) folder, or in a project of this company;
- for a project slot: it is in that same project.

**Invariants**

- A thread is the main orchestrator of at most one company workspace. Setting it for a second one fails with
  "Clear this thread's other company designation first." [Orchestrator.ts:160-164]
- A thread may hold the main role and a project role at the same time. The menu then offers "Choose another main
  orchestrator…" and "Choose another project orchestrator…" [orchestratorStore.ts:131].
- Writes are atomic: the file is written to `orchestrators.json.new`, then renamed [OrchestratorState.ts:32-33].
- One server-wide semaphore serialises every selection and every clean-up [Orchestrator.ts:38, 41-42, 188-191].
- The web drops a `get` result that arrives after a newer `set`, using a per-relay revision counter
  [orchestratorStore.ts:54-66].

**Preconditions and errors.** All are `TaskLeaseError` with `reason: "unavailable"`, except a missing model
[apps/server/src/banneret/Orchestrator.ts:104-108].

| Condition                                        | Message                                                       | Source                                             |
| ------------------------------------------------ | ------------------------------------------------------------- | -------------------------------------------------- |
| This machine has not joined the company's relay  | Join this company on this machine first.                      | [Orchestrator.ts:119-120]                          |
| No Enterprise workspace uses that relay          | Choose a company workspace.                                   | [Orchestrator.ts:125]                              |
| `set` with an invalid thread                     | Choose an active thread in this workspace.                    | [Orchestrator.ts:154-155]                          |
| Thread is already another workspace's main       | Clear this thread's other company designation first.          | [Orchestrator.ts:164]                              |
| `ensure` or a new-thread hand-off finds no model | No model is available on this machine. (`reason: "no_model"`) | [apps/server/src/banneret/Orchestrator.ts:104-108] |
| Take finds no orchestrator thread to open        | The orchestrator thread could not be opened.                  | [Orchestrator.ts:222]                              |

The web shows a failed `set` or `ensure` as a toast titled "Could not select the orchestrator", with the error's
message as its description and no error class name [apps/web/src/banneret/orchestratorStore.ts:32-44]. A failed `get`
is silent.

A `no_model` failure has its own toast: "No model is available on this machine." with one button, **Choose a
model**, which opens Settings → Threads → Model for that machine [apps/web/src/banneret/noModel.tsx:29-41]. A sandbox
hand-off request shows the same toast. So does a **Take** that claimed the task but had no model for the
orchestrator thread: the result carries `handoffFailure: "no_model"` and the claim stays
[apps/server/src/banneret/lease/LeaseService.ts:987-1009] [apps/web/src/banneret/leaseStore.ts:285]. **Take now** on a hand-off card
shows the toast too, and the card keeps its status [apps/web/src/banneret/chat/HandoffCards.tsx:179-183]. The
background hand-off check only logs it [apps/server/src/banneret/chat/Handoffs.ts:154].

### How a person designates, retires and replaces

The thread menu gains these items when the thread's project belongs to a company workspace with a relay and the
client holds the orchestration-operate scope [orchestratorStore.ts:78-87, 165-182] [apps/web/src/components/Sidebar.tsx:2725]:

| Thread is…                                 | Item                                                                             | Effect                                  |
| ------------------------------------------ | -------------------------------------------------------------------------------- | --------------------------------------- |
| not the main                               | Use as my main orchestrator for `<company>`                                      | `set` main to this thread               |
| the main                                   | Retire as main orchestrator                                                      | `set` main to null                      |
| the main                                   | Choose another… (submenu of active threads in the company or in scratch folders) | `set` main to the picked thread         |
| in a company project, not its orchestrator | Use as this project's orchestrator                                               | `set` that project to this thread       |
| the project orchestrator                   | Demote (stop being this project's orchestrator)                                  | `set` that project to null              |
| the project orchestrator                   | Choose another… (submenu of active threads in that project)                      | `set` that project to the picked thread |

Labels: [orchestratorStore.ts:136-148]. The submenu leaves out archived and settled threads
[orchestratorStore.ts:105-113]. For a No project thread, the menu uses the active workspace in the switcher
[orchestratorStore.ts:84].

Settle, Archive and Delete are T3's own thread actions. They end the role through the cleaner above.

### The sidebar row

In a company workspace the sidebar shows a **Main orchestrator** row above Today
[EnterpriseSidebarRows.tsx:107-127]. Its label is the designated thread's title, or "Main orchestrator" when
there is none or it is no longer active [EnterpriseSidebarRows.tsx:125]. Clicking it runs `ensure` and opens the
thread, creating one if needed [EnterpriseSidebarRows.tsx:109-121]. The row is hidden for people whose admission
is `outside` [EnterpriseSidebarRows.tsx:107]. The web refreshes the designation when the cached main thread is
settled or archived in another window [OrchestratorMarker.tsx:7-21].

### What designation changes for the thread

| Feature                                                           | Main                                       | Project                                 | Source                                                                                                            |
| ----------------------------------------------------------------- | ------------------------------------------ | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Company agent tools in a No project folder                        | yes                                        | n/a (a project thread already has them) | [agents/AgentRelays.ts:113-123] [docs/banneret/agents.md:321]                                                     |
| Receives tasks on Take and accepted hand-offs                     | yes, as fallback                           | yes, for its repository                 | [Orchestrator.ts:208-219]                                                                                         |
| Memory strip, review cards, `/memory`, knowledge folders, watcher | yes                                        | yes                                     | [apps/server/src/banneret/memory/watcher.ts:68-73] [plugins/workspace.ts:31]; see [memory](memory.md)             |
| Review my workflow                                                | yes (covers its project orchestrators too) | no                                      | [apps/server/src/banneret/memory/workflowHandlers.ts:46-48, 129] [apps/web/src/banneret/workflowPalette.ts:12-23] |
| `banneret_pause` tool                                             | yes                                        | yes                                     | [apps/server/src/banneret/agents/pause.ts:5-13]; see [safety](safety.md)                                          |
| Receiving target for imported memory                              | yes                                        | yes                                     | `memory.targets` lists every designated thread [apps/server/src/banneret/lease/LeaseService.ts:854-862]           |
| Listed with `projectOrchestratorFor` in thread tools              | no                                         | yes                                     | [OrchestratorThreadList.ts:35-48]                                                                                 |

### Header controls

Every thread with a timeline, designated or not, shows one header row: Tool access levels, the agent header
(wake settings), and Pause new work / Stop all [apps/web/src/banneret/chat/AgentSettings.tsx:339-356]. The memory
strip wraps the timeline and shows its counts only for orchestrators; the main orchestrator also gets Review my
workflow [apps/web/src/banneret/MemoryStrip.tsx:76-92]. The controls themselves belong to [safety](safety.md),
[chat](chat.md) and [memory](memory.md).

### Subagents

Subagents are T3's own child threads (`delegate_task`) or provider-native subagents [docs/user/subagents.md:5-12].
They are never designated. A designation names one thread id, so a parent's children get no orchestrator role.
Stopping a parent stops its delegated subagents [docs/user/subagents.md:18].

### Default model for a new orchestrator thread

`ensure` and a "new thread" hand-off launch a thread with [apps/server/src/banneret/Orchestrator.ts:91-121]:

| Field               | Value                                     |
| ------------------- | ----------------------------------------- |
| model               | resolved for the target project, as below |
| runtime mode        | `settings.defaultRuntimeMode`             |
| interaction mode    | `default`                                 |
| workspace strategy  | `root` (no worktree)                      |
| created by / source | `user` / `web`                            |

One function picks the model, for the project the thread is launched in
[apps/web/src/banneret/newThreadModel.ts:75-99]. The server bundles it from the web app, and it uses the web's own
rule for the automatic pick, so nothing there may need a browser. In order:

1. The saved default: the project's own, else the machine's. A project default whose provider is off in that
   project, or whose model is hidden, does not count [packages/shared/src/projectSettings.ts:139-165].
2. Else the automatic pick that Settings shows as "selected automatically": the first provider group, its first
   selectable instance and that instance's default model [apps/web/src/providerInstances.ts:282-296]. If the person hid
   that model, the first visible default, else the first visible model in their order.
3. If that model's usage window is used up and the saved fallback can run, the fallback
   [packages/shared/src/usageLimits.ts:67-104].

A saved default counts only while its provider can run. One whose provider is off, gone, signed out, not
installed or in an error state gives way to the automatic pick. One whose provider has not been checked yet is
kept [apps/web/src/banneret/newThreadModel.ts:86-92] [apps/web/src/banneret/newThreadModel.test.ts:125-194]. Settings still
shows such a saved default, with a note on the Model row
[apps/web/src/components/settings/ProjectDefaultsSettings.logic.ts:19-57].

If steps 1 and 2 find no model on a provider that can run, the launch fails with `no_model`.

The web's own new-thread screens do not use this function; see Known gaps. A web test checks that this
function's automatic pick equals the one Settings shows [apps/web/src/banneret/newThreadModel.test.ts:55-113]. It does
not run the web's new-thread screens.

"Review my workflow" launches no thread. It runs in the main orchestrator thread with that thread's current
model [apps/server/src/banneret/memory/workflowModel.ts:82-115].

## Interactions

### Take and hand-off routing

1. The person presses **Take** on a task. Unless **Just claim it** is checked, the web passes the task id as
   `handoffTaskId` [apps/web/src/banneret/LeaseControls.tsx:336, 367].
2. The lease service claims the task. Only on outcome `taken` does it return a `handoff` with the task URL,
   title, last release note and claim id [LeaseService.ts:556-568].
3. The RPC handler calls `sendTask` [LeaseService.ts:984-1003]. A company whose tasks capability is owned by
   another source only claims; nothing is sent [LeaseService.ts:986-988].
4. `sendTask` picks the destination [Orchestrator.ts:207-219]:
   - a project orchestrator whose project's remote matches the task repository;
   - else the main orchestrator;
   - else a new main created by `ensure` (see Known gaps).
5. For an accepted hand-off with "Where it continues: A new thread", it launches a new thread in the destination's
   project [Orchestrator.ts:224-232] [LeaseControls.tsx:392-401] [apps/server/src/banneret/chat/Handoffs.ts:117].
6. It queues one message: the task as JSON (relay origin, task id, issue, URL, title, repository, last release
   note), a sandbox line when a new sandbox was chosen, and "Use the `banneret_start_task` prompt" (project) or
   "`banneret_route_task`" (main) [Orchestrator.ts:233-258]. Command and message ids derive from a hash of relay,
   task URL and claim, so a retry does not send twice [Orchestrator.ts:223, 251-252].
7. The result detail reads "Taken. Sent to `<thread title>`." or "Taken. Could not send to your orchestrator.
   `<reason>`" [LeaseService.ts:995-1000].

`banneret_route_task` tells the main orchestrator to find the project orchestrator here or on a linked machine,
and, if none exists, to agree with the person where to create one and ask the person to mark it
[apps/server/src/banneret/agents/startTask.ts:17-20]. Hand-off mechanics belong to
[asks, hand-offs and reviews](asks-handoffs-reviews.md); Take and leases to [tasks and leases](tasks-and-leases.md);
the sandbox path to [pool](pool-and-shared-machines.md).

### Company agent on the relay

`AgentRelays.forThread` returns a company relay for a thread in a company project, or for the designated main in
a No project folder [agents/AgentRelays.ts:106-133]. That thread then gets the relay's agent tools at or below the
person's role [agents/AgentRelays.ts:47-65].

### Thread moves that exist today

No action moves a thread to another project or workspace. What ships:

| Mechanism                                         | What moves                                                                | Limits                                                                                                         | Source                                                                                                           |
| ------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Turn into project (`thread.project.adopt-folder`) | A scratch thread becomes a thread of a new project at the same folder     | No unfinished work; the target project's root must equal the thread's current folder; worktree path is cleared | [apps/server/src/orchestration-v2/Orchestrator.ts:6008-6030] [docs/user/thread-sidebar.md:17]                    |
| `t3_thread_transfer` `fork`                       | Copies context into a new thread with the same setup, same project        | No project change                                                                                              | [apps/server/src/mcp/toolkits/thread/tools.ts:169-194] [apps/server/src/mcp/toolkits/thread/handlers.ts:204-213] |
| `t3_thread_transfer` `merge_back`                 | Merges context into a related thread in the same project                  | Same project only                                                                                              | [mcp/toolkits/thread/tools.ts:172]                                                                               |
| `t3_worktree_handoff`                             | Moves this thread into a new worktree and branch                          | Same project; ends the live session                                                                            | [apps/server/src/mcp/toolkits/worktree/tools.ts:28-40]                                                           |
| Portable hand-off                                 | Budgeted history to a new provider session (provider switch, fork)        | History cap `T3CODE_CONTEXT_HANDOFF_TOKEN_CAP`, default 16000                                                  | [docs/user/portable-handoffs.md:3-20]                                                                            |
| `banneret_move_task` prompt                       | A task's work (branch, Goal/Done/Next) to another machine, not the thread | Company tasks only                                                                                             | [docs/banneret/agents.md:347] [agents/startTask.ts:12, 23]                                                       |
| `delegate_task` to a linked machine               | Starts a new thread there                                                 | New thread, not a move                                                                                         | [docs/user/subagents.md:9, 21]                                                                                   |

"Threads from older T3 Code versions" is a one-time database migration, not a move [docs/user/thread-migration.md:1-8].

## Mechanism and shipped defaults

| Setting or rule                         | Kind           | Shipped value                                                                                                        | Where it is set            | Source                                                                                                         |
| --------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Roles                                   | mechanism      | main (one per company workspace), project (one per project)                                                          | code                       | [OrchestratorState.ts:11]                                                                                      |
| Scope of a designation                  | mechanism      | this machine only                                                                                                    | file on the machine        | [OrchestratorState.ts:12-16]                                                                                   |
| Workspaces that can have orchestrators  | mechanism      | company (Enterprise) workspaces with a joined relay; none in Personal                                                | code                       | [Orchestrator.ts:119-125], gap                                                                                 |
| Clear role on settle, archive, delete   | mechanism      | on                                                                                                                   | code                       | [Orchestrator.ts:71-77]                                                                                        |
| T3 automatic settlement of idle threads | default (T3)   | after 7 days, also for orchestrators                                                                                 | Settings → Threads         | [packages/contracts/src/settings.ts:99] [apps/server/src/orchestration-v2/ThreadSettlementService.ts:185], gap |
| Take sends the task to an orchestrator  | default        | on ("Just claim it" unchecked)                                                                                       | Take dialog                | [LeaseControls.tsx:336]                                                                                        |
| Where an accepted hand-off continues    | default        | the project orchestrator                                                                                             | hand-off dialog            | [LeaseControls.tsx:335, 399]                                                                                   |
| Delivery of the task message            | mechanism      | queued behind the running turn                                                                                       | code                       | [Orchestrator.ts:255]                                                                                          |
| New orchestrator thread title           | default        | `<company> orchestrator`                                                                                             | code                       | [Orchestrator.ts:173]                                                                                          |
| Model for a new orchestrator thread     | default        | saved default for the project or machine, else the automatic pick; then the saved fallback on a used-up usage window | Settings → Threads → Model | [apps/web/src/banneret/newThreadModel.ts:75-99]                                                                |
| Sidebar row for outside collaborators   | policy in code | hidden                                                                                                               | code                       | [EnterpriseSidebarRows.tsx:107], gap                                                                           |

## Known gaps

- The web's new-thread screens do not use the function the server uses. They combine the same automatic pick
  and usage fallback themselves, without its rule that skips a saved default whose provider cannot run
  [apps/web/src/hooks/useHandleNewThread.ts:179-200]
  [apps/web/src/lib/seedDraftModelSelection.ts:23-37] [apps/web/src/components/ChatView.tsx:852-862] →
  [PRD-ORCH-default-model-resolution](../prd/PRD-ORCH-default-model-resolution.md) R1.
- Opening the Main orchestrator row, and a Take with no orchestrator, create a main orchestrator without asking;
  no onboarding card → [PRD-ORCH-onboarding](../prd/PRD-ORCH-onboarding.md).
- No "Move to…" for threads between projects or workspaces → [PRD-ORCH-move-thread-to](../prd/PRD-ORCH-move-thread-to.md).
- Designation is per machine and Enterprise-only; it should be per person per workspace, Personal included →
  [PRD-ORCH-move-thread-to](../prd/PRD-ORCH-move-thread-to.md) R7–R8.
- Replacing an orchestrator never asks whether to settle the old one; no Archive orchestrator item; T3's automatic
  settlement settles idle orchestrators and clears their role →
  [PRD-ORCH-move-thread-to](../prd/PRD-ORCH-move-thread-to.md) R10–R13.
- The Main orchestrator row is hidden by admission, not by a named permission → no PRD.
- Company personas are not built. The relay's old personas package is wired with an empty catalogue, so it serves
  no persona [relay cmd/hub/phase3.go:189-190], and does not fit the design in
  [PRD-ORCH-personas](../prd/PRD-ORCH-personas.md).

## Decisions

- [ORCH-01 Personal main orchestrators](../decisions/ORCH-01-personal-main-orchestrator.md)
- [ORCH-02 Company personas](../decisions/ORCH-02-company-personas.md)

Sources: fork `dc78f29f`, relay `1b83753c`.
