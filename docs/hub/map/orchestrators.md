# Orchestrators

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.
>
> "Following a move", the picker's **Continue on another machine…** row, the elsewhere line of "The sidebar row",
> and the relay record in "What it is" describe the ORCH-03 change (relay contract: orchestrator designations).
>
> The section "Default model for a new orchestrator thread", and the rows that name `no_model`, cite fork
> `3435387e59`.
>
> "Moving a thread", "Agent tools", "How a person designates, retires, replaces and archives", the replace,
> Personal and settlement rows of "Designation slot", and the Personal paragraph cite fork `1d2eed640d`.
>
> "Setting up the main orchestrator", "The sidebar row", the `create`, `choose` and `configure` rows of "Designation
> slot", the Personal paragraph and step 4 of "Take and hand-off routing" cite fork `aacc8e258c`.

## What it is

An orchestrator is an ordinary T3 thread that a person designates for a role in a workspace. Each person has at
most one of each role per workspace, in Default and in each company workspace:

- **Main orchestrator:** one per workspace. It may live in a project of that workspace or in a No project
  (scratch) folder. It receives tasks the person takes and routes them.
- **Project orchestrator:** one per project, optional. It receives tasks for that project's repository.

Designation is a local record on the machine. A company's relay also keeps one record per person and role (which
machine and thread hold it, and which holder it replaced), so the person's other machines can show where it is
[relay contract](../../banneret/relay-v1/README.md#orchestrator-designations). Default has no relay: a machine asks
the machines it links to instead (see "Following a move"). The thread itself stays a
normal T3 thread: same composer, same provider session, same settle and archive actions. Designation adds
behaviour around it: it receives tasks on Take, it gets the company tools even in a No project folder (main of a
company only), it gets the memory and workflow-review features that belong to orchestrators, and T3's automatic
settlement never settles it.

Setting, clearing or creating the main orchestrator over WebSocket requires a verified person session.
An agent can request a set or clear, and each request needs approval from a verified person. A project
change preserves the main slot, even when both roles name the same thread. Settling a replaced project
orchestrator also requires a verified person. A person-started message carries `personVerified`
after the server verifies its author. The message keeps its original creation source. An older
message with no marker cannot authorize Auto or Always. Those records do not identify a verified
person session. Relay deliveries, their paused replays, and imported history carry agent attribution.
Answering a runtime question or routing a task to the company main carries the verified status of
the answering or routing session.
Editing a queued prompt from an unverified session drops any existing person attribution.
Changes to thread or run inputs advance the revision in the store, including direct service writes.
Each run has its own authority. Auto, Always, and provider sign-out require a verified actor at that
run’s current revision. A held tool call also needs the revision at which it was authorized. Read
receipts preserve authority, and background release or retry carries it forward only while the
authorized revision is current. An unverified edit, provider switch, or directory move invalidates
the earlier grant. A schedule change advances its own revision, including moves within a project.
A bound schedule also needs the thread revision it was authorized against. Already queued deliveries
keep the schedule revision they were dispatched with. Forwarding a message between agents does not
transfer person authority to the receiving run.
Saving or re-enabling a schedule records the caller's verified attribution. A timing edit
or a move of its bound thread reauthorizes the schedule too. Scheduled firings and manual runs from a verified person use the saved
prompt's attribution. An unverified manual run, an older schedule without verified attribution,
and input supplied by a webhook run as agent-authored.

A local MAIN in conflict with a peer can reclaim the relay slot from its Orchestrator thread menu.
The verified person reselects the local thread and keeps the peer thread.

The Hub never makes a main orchestrator on its own. The first time a person opens the sidebar row with none set,
a setup card asks. See "Setting up the main orchestrator".

A thread can also move to another project or workspace, keeping its id and history, or be copied there when a move
would leave its own folder behind. See "Moving a thread".

Company persona discovery and commands are defined in the [signed relay contract](../../banneret/relay-v1/README.md#personas).
The Hub shows a company's personas, lets a permitted person hold a persona's duty from their machine with its
hand-off note or chat with a persona privately, and lists persona approvals in Needs you. See "Company personas"
and "Personal persona sessions". The persona's own work loop ships off; Known gaps lists what it leaves out of
[PRD-ORCH-personas](../prd/PRD-ORCH-personas.md).

## Parts

| Part                                 | Where                                                     | What it does                                                                                                                                                                                                                                                                                                              |
| ------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Designation store                    | app server, `<stateDir>/banneret/orchestrators.json`      | Holds `{ main, projects, choice? }` per workspace key: a company workspace's id, or `personal`. `choice` is the person's answer to the setup card while `main` is null [apps/server/src/banneret/OrchestratorState.ts:11-60] [apps/server/src/banneret/OrchestratorScope.ts:10]                                           |
| Refused roles                        | app server, `banneret/orchestrator-refusals.json`         | The roles a relay refused to take from a background publish: key `<relay origin> <slot>`, value `{ threadId, revision }`, where `revision` is the relay record's, or null when it had none [apps/server/src/banneret/OrchestratorState.ts]                                                                                |
| Workspace scopes                     | app server, `OrchestratorScope.ts`                        | Default, and each company workspace with a relay; says whether a project belongs to each [apps/server/src/banneret/OrchestratorScope.ts:21-50]                                                                                                                                                                            |
| Selection service                    | app server, `Orchestrator.ts`                             | `get`, `set`, `create`, `choose` and `configure` under one process-wide lock; `set` carries the answer to "replace?" and the move into No project [apps/server/src/banneret/Orchestrator.ts:113-245]                                                                                                                      |
| Default across machines              | app server, `defaultRoles.ts`                             | States the Default roles that leave with a thread, checks them on arrival, and reads a linked machine's main over `GET /api/links/default-orchestrator` [apps/server/src/banneret/defaultRoles.ts]                                                                                                                        |
| Designation cleaner                  | app server, `OrchestratorState.ts`                        | Clears every role a thread holds when it is settled, archived or deleted [apps/server/src/banneret/Orchestrator.ts:49-50, 67-83] [apps/server/src/banneret/OrchestratorState.ts:42-60]                                                                                                                                    |
| Settlement skip                      | app server, `ThreadSettlementService.ts`                  | T3's sweep leaves every designated thread out of its candidates [apps/server/src/orchestration-v2/ThreadSettlementService.ts:361, 384-389] [apps/server/src/banneret/OrchestratorState.ts:79-100]                                                                                                                         |
| Thread move service                  | app server, `ThreadMove.ts`                               | `plan`, `move` and `copy`, and their three WS calls [apps/server/src/banneret/ThreadMove.ts:141-300] [packages/contracts/src/banneretThreadMove.ts:8-60]                                                                                                                                                                  |
| Agent tools                          | app server, `agents/threadTools.ts`, `threadHandlers.ts`  | `banneret_thread_move`, `banneret_orchestrator`, `banneret_open_item` and `banneret_project_orchestrator` (refused outside the main orchestrator), offered to every thread; each acts in its own workspace and No project [apps/server/src/banneret/agents/threadTools.ts:24-55] [apps/server/src/banneret/agents/mcp.ts] |
| Task sender                          | app server, `Orchestrator.ts`                             | Sends a taken or handed-off task to the right orchestrator thread [apps/server/src/banneret/Orchestrator.ts:201-260]                                                                                                                                                                                                      |
| Thread-list marker                   | app server, `OrchestratorThreadList.ts`                   | Adds `projectOrchestratorFor: <relay origin>` to designated threads in the upstream thread list tools [apps/server/src/banneret/OrchestratorThreadList.ts:28-50]                                                                                                                                                          |
| Company-thread check                 | app server, `agents/AgentRelays.ts`                       | Treats a designated No project main as a thread of that company [apps/server/src/banneret/agents/AgentRelays.ts:113-123]                                                                                                                                                                                                  |
| Role flags for memory, pause, skills | app server, `plugins/workspace.ts`                        | Computes `main` and `orchestrator` for a thread [apps/server/src/banneret/plugins/workspace.ts:20-31]                                                                                                                                                                                                                     |
| Web store                            | web, `orchestratorStore.ts`                               | Caches designations per machine and workspace (Default has an empty relay origin); runs the RPC [apps/web/src/banneret/orchestratorStore.ts:45-78]                                                                                                                                                                        |
| Thread menu                          | web, `threadMenu.ts`                                      | Builds the Banneret items of the thread menu for the sidebar, the chat header and the command palette [apps/web/src/banneret/threadMenu.ts:88-262]                                                                                                                                                                        |
| Question dialog                      | web, `ThreadMoveHost.tsx`, `threadMoveStore.ts`           | One dialog for every question a move or a designation asks; mounted once [apps/web/src/banneret/ThreadMoveHost.tsx:45-85] [apps/web/src/banneret/threadMoveStore.ts:41-75]                                                                                                                                                |
| Sidebar row                          | web, `MainOrchestratorRow.tsx`, `PersonalRows.tsx`        | One row, in a company workspace above Today and in Default above its projects [apps/web/src/banneret/MainOrchestratorRow.tsx] [apps/web/src/banneret/EnterpriseSidebarRows.tsx:107-110]                                                                                                                                   |
| Setup card                           | web, `OrchestratorSetup.tsx`, `orchestratorSetupStore.ts` | The card and the toast that opens it; the host is mounted once [apps/web/src/banneret/OrchestratorSetup.tsx] [apps/web/src/banneret/orchestratorSetupStore.ts]                                                                                                                                                            |
| Project marker                       | web, `OrchestratorMarker.tsx`                             | "Project orchestrator" beside a designated thread's title [apps/web/src/banneret/OrchestratorMarker.tsx:23-41]                                                                                                                                                                                                            |
| RPC contract                         | contracts                                                 | `leases.orchestrator`, payload `OrchestratorSelection`, result `OrchestratorDesignations` [packages/contracts/src/taskLeases.ts:14, 180-195, 207-210]                                                                                                                                                                     |

## Behaviour

### Designation slot (one per machine, per workspace, per role)

The role key is `main`, or a project id for a project orchestrator. The workspace key is a company workspace's id,
or `personal`. Persistent state is the JSON file. The web keeps a cache only.

| State             | Event                                                                 | Next state                          | Notes and source                                                                                                                                                                                                                                                                                                              |
| ----------------- | --------------------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Empty             | `set` with a valid thread                                             | Designated(t)                       | [Orchestrator.ts:113-245]                                                                                                                                                                                                                                                                                                     |
| Empty             | `set` with an active thread from outside the workspace, `moveIn` true | Designated(t)                       | The thread moves into No project first, then is set; see "Moving a thread" [Orchestrator.ts:200]                                                                                                                                                                                                                              |
| Designated(t)     | `set` with another valid thread u, `replace: "settle"`                | Designated(u)                       | Then t is settled. Nothing changes if t still has unfinished work [Orchestrator.ts:186-200, 226-244]                                                                                                                                                                                                                          |
| Designated(t)     | `set` with another valid thread u, `replace: "keep"`                  | Designated(u)                       | t stays an ordinary active thread [Orchestrator.ts:186-200]                                                                                                                                                                                                                                                                   |
| Designated(t)     | `set` with another valid thread u and no `replace`                    | Designated(t)                       | Refused: "Choose whether to settle `<title>`." The web asks Settle, Keep both or Cancel first [Orchestrator.ts:186-190]                                                                                                                                                                                                       |
| Designated(t)     | `set` with `threadId: null` (Retire main, Demote project)             | Empty                               | t stays an ordinary active thread                                                                                                                                                                                                                                                                                             |
| Empty (main only) | `create`                                                              | Designated(new)                     | Launches a new thread in the machine's scratch project, titled `<company display name> orchestrator` (`Company orchestrator` if the relay has no display name; `Default orchestrator` in Default), with the model and Banneret tool level the card chose, else the default model and read and write [Orchestrator.ts:213-222] |
| Empty (main only) | `create` when the machine has no model                                | Empty                               | No thread is launched and nothing is saved. The error is `no_model` [apps/server/src/banneret/Orchestrator.ts:82-100]                                                                                                                                                                                                         |
| Designated(t)     | `create`                                                              | Designated(t)                       | The call is refused, so a second window or a second click makes no second thread                                                                                                                                                                                                                                              |
| Designated(t)     | `configure`                                                           | Designated(t)                       | Applies the model and Banneret tool level to t. Refused with "Set up a main orchestrator for `<workspace>` first." when the slot is empty                                                                                                                                                                                     |
| Designated(t)     | t settled, archived or deleted                                        | Offline for main, Empty for project | The main designation is retained while its thread is unavailable. The project roles end.                                                                                                                                                                                                                                      |
| Designated(t)     | T3's automatic settlement sweep                                       | Designated(t)                       | t is not a candidate, whatever its settings say [ThreadSettlementService.ts:361, 384-389]                                                                                                                                                                                                                                     |
| Designated(t)     | t moved out of the workspace                                          | Empty                               | A main role ends when the thread lands in a project that is not of the workspace; a project role ends when it lands in another project [ThreadMove.ts:253-262]                                                                                                                                                                |
| Designated(t)     | `get`, and t is no longer valid                                       | Same on disk                        | The returned view omits stale roles and reports `choice: "deferred"` for a stale main. The read writes nothing [Orchestrator.ts]                                                                                                                                                                                              |
| Designated(t)     | A successful selection mutation, and t is no longer valid             | Valid roles                         | The mutation saves its result without stale roles [Orchestrator.ts]                                                                                                                                                                                                                                                           |
| Any               | Restart                                                               | same                                | The designation is read from the file [OrchestratorState.ts:17-23]                                                                                                                                                                                                                                                            |

A thread is **valid** for a slot when all of these hold [Orchestrator.ts:128-139]:

- it exists and is not archived, deleted, settled, or marked "settled" by override;
- for `main`: it belongs to this workspace, whether it is in No project or a project. A project of Default is
  one that no workspace claims; a named Solo workspace holds no orchestrators;
- for a project slot: it is in that same project.

**Invariants**

- A thread is the main orchestrator of at most one workspace, Default included. Setting it for a second one fails
  with "Retire this thread as main orchestrator for `<workspace>` first." [Orchestrator.ts:178-184]
- A thread may hold the main role and a project role at the same time.
- Writes are atomic: the file is written to `orchestrators.json.new`, then renamed [OrchestratorState.ts:32-33].
- One server-wide semaphore serialises every selection, every clean-up and every move [OrchestratorState.ts:11]
  [Orchestrator.ts:247-250].
- The web uses a per-workspace revision to keep an older `get` result from overwriting a newer read or mutation
  [orchestratorStore.ts:54-66].
- A replace that settles checks the old thread first and changes nothing when it is still working. If the settle
  itself fails after the new one is set, the error says so and the new designation stands [Orchestrator.ts:226-244].

**Preconditions and errors.** All are `TaskLeaseError` with `reason: "unavailable"`, except a missing model
[apps/server/src/banneret/Orchestrator.ts:82-100].

| Condition                                              | Message                                                            | Source                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------- |
| This machine has not joined the company's relay        | Join this company on this machine first.                           | [Orchestrator.ts:117-123]                         |
| No workspace uses that relay                           | Choose a company workspace.                                        | [Orchestrator.ts:125-126]                         |
| `set` with an invalid thread                           | Choose an active thread in this workspace.                         | [Orchestrator.ts:172-173]                         |
| `set` with a thread outside the workspace, no `moveIn` | Move this thread into `<workspace>` first.                         | [Orchestrator.ts:175]                             |
| Thread is already another workspace's main             | Retire this thread as main orchestrator for `<workspace>` first.   | [Orchestrator.ts:182]                             |
| The slot holds another thread, no `replace`            | Choose whether to settle `<title>`.                                | [Orchestrator.ts:188]                             |
| `replace: "settle"` and the old thread is working      | `<title>` is still working. Finish or stop it first, or keep both. | [Orchestrator.ts:196]                             |
| `create` or a new-thread hand-off finds no model       | No model is available on this machine. (`reason: "no_model"`)      | [apps/server/src/banneret/Orchestrator.ts:82-100] |
| `choose` while a main orchestrator is set              | You already have a main orchestrator for `<workspace>`.            | [Orchestrator.ts]                                 |
| `configure` with no main orchestrator                  | Set up a main orchestrator for `<workspace>` first.                | [Orchestrator.ts]                                 |
| Take finds no orchestrator to send the task to         | No orchestrator to send it to. (`reason: "no_orchestrator"`)       | [Orchestrator.ts]                                 |
| Take finds no orchestrator thread to open              | The orchestrator thread could not be opened.                       | [Orchestrator.ts:262]                             |

The web shows a failed `set` as a toast titled "Could not select the orchestrator", with the error's message as its
description and no error class name [apps/web/src/banneret/orchestratorStore.ts:32-44]. The setup card shows its own
failures inside the card, under "Could not make this an orchestrator." A failed `get` is silent.

A `no_model` failure has its own toast: "No model is available on this machine." with one button, **Choose a
model**, which opens Settings → Threads → Model for that machine [apps/web/src/banneret/noModel.tsx:29-41]. A sandbox
hand-off request shows the same toast. So does a **Take** that claimed the task but had no model for the
orchestrator thread: the result carries `handoffFailure: "no_model"` and the claim stays
[apps/server/src/banneret/lease/LeaseService.ts:987-1009] [apps/web/src/banneret/leaseStore.ts:285]. **Take now** on a hand-off card
shows the toast too, and the card keeps its status [apps/web/src/banneret/chat/HandoffCards.tsx:179-183]. The
background hand-off check shows nothing: the hand-off waits and nothing is taken
[apps/server/src/banneret/chat/Handoffs.ts:190, 242, 260].

### Setting up the main orchestrator

Each person has one answer per workspace and machine, kept in `orchestrators.json` under the workspace's key as
`choice` beside `main` and `projects`. The answer is **Unasked** (no `main`, no `choice`), **Deferred**,
**Declined**, or **SetUp** (a `main` is set; `choice` is cleared). `saveDesignations` decides it for every writer,
so retiring the main or moving it out reaches Deferred. A settled, archived or deleted main is shown as Offline until the person changes the designation [apps/server/src/banneret/OrchestratorState.ts:30-60].

| State                | Event                                                 | Next state           | Notes                                                     |
| -------------------- | ----------------------------------------------------- | -------------------- | --------------------------------------------------------- |
| Unasked              | open the row, press Escape or the close button        | Unasked              | The card is a view: it records nothing                    |
| Unasked              | Create my main orchestrator (`create`)                | SetUp                | One thread, designated and opened                         |
| Unasked              | Use an existing thread (`set`)                        | SetUp                | The thread is designated; it keeps its model and settings |
| Unasked              | Not now (`choose` deferred)                           | Deferred             |                                                           |
| Unasked              | I don't want one (`choose` declined)                  | Declined             |                                                           |
| Deferred or Declined | click the row (**Set up orchestrator**)               | same                 | The same card opens                                       |
| Deferred or Declined | Create or Use an existing thread                      | SetUp                |                                                           |
| Deferred or Declined | Not now or I don't want one                           | Deferred or Declined | The latest answer stands                                  |
| SetUp                | main retired, archived, settled, deleted or moved out | Deferred             | The row reads **Set up orchestrator**                     |
| any                  | restart                                               | same                 | Read from the file; nothing is held in memory             |

A Declined answer differs from Deferred in what is said, not in what is shown: both reopen the same card on a click
and nothing else ever prompts. The file shape is read by an earlier release, which ignores `choice`; a file without
it is Unasked.

**The card.** It opens as a dialog over whatever is on screen, from the sidebar row while no main is set, from the
command palette item **Set up orchestrator…** (listed only while the active workspace has no main), and from the
**Set up orchestrator** action of the Take notice. The card explains how a main orchestrator coordinates project
orchestrators, receives the person's tasks, and keeps memory and rules. The person can edit these values before
confirming.

| Value           | Control                                                                             | Recommended                        | Applied by                                          |
| --------------- | ----------------------------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------- |
| Model           | The composer's model picker                                                         | The model a new thread starts with | `create`, on the thread                             |
| Who can wake it | The header's wake options; only where the relay offers agent chat; never in Default | Only me                            | The thread's own wake setting, right after `create` |
| Tool access     | None, Read, Read and write                                                          | Read and write                     | `create`, on the thread                             |
| Memory          | A switch for the whole machine                                                      | As the machine has it              | The machine's memory setting, right after `create`  |

At narrow widths, the setup card wraps the workspace title and keeps the model picker and Memory switch inside the card. The model picker shows the full name in its tooltip.

Its actions are **Create my main orchestrator**, **Use an existing thread…** (the active threads of the workspace and
No project, one Back, and with none one action, **Create one instead**), **Not now** and **I don't want one**.
The card explains that each project can have its own orchestrator and offers to designate one for the project
on screen when it belongs to the workspace. A thread that
cannot be picked without moving it (from another workspace) is reached from its own menu.

Failures show inside the card and identify whether creation or saving the answer failed. The answer stays unchanged.
**Create** is refused while a main is set, which a card left open in another window can meet: the card says so, makes nothing else and refreshes the sidebar. Saving the wake setting sends the thread's chat name back as it is. While the machine's enrolments are still loading the card does not claim the company is not joined. A thread made by **Create** stands even when the wake
or memory setting that follows cannot be saved: a notice says which. On a machine that has not joined the company the
card shows "Join this company on this machine first." with **Join on this machine…**; with no model it disables
**Create** and offers **Choose a model**. The [native phone apps](desktop-service-cli.md#phones), which are out of
scope, have no setup card, orchestrator or **Move to…** item.

### How a person designates, retires, replaces and archives

The thread menu gains two items for every thread, when the client holds the orchestration-operate scope: **Move to…**
and **Orchestrator**, one submenu that holds all the items below. The sidebar's context menu, the chat header's thread
menu and the command palette's thread actions build them from one function. When **Move to…** is offered,
it handles both project and workspace moves in one picker [apps/web/src/banneret/threadMenu.ts:88-262]
[apps/web/src/components/Sidebar.tsx:2725] [apps/web/src/hooks/useThreadActionMenu.ts:372]:

| Thread is…                                                    | Item                                                                                                   | Effect                                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| any (one item for Default and one per company)                | Make my main orchestrator for `<workspace>`                                                            | `set` main for that workspace to this thread                               |
| the main of that workspace                                    | Retire as main orchestrator for `<workspace>`                                                          | `set` main to null; the thread stays                                       |
| the main of that workspace                                    | Orchestrator setup…                                                                                    | Opens Setup in the Orchestrator surface                                    |
| the main of that workspace                                    | Replace main orchestrator for `<workspace>`… (active threads of that workspace and No project threads) | `set` main to the picked thread, with the question below                   |
| in a project of Default or of a company, not its orchestrator | Use as this project's orchestrator                                                                     | `set` that project to this thread                                          |
| the project orchestrator                                      | Demote (stop being this project's orchestrator)                                                        | `set` that project to null                                                 |
| the project orchestrator                                      | Replace this project's orchestrator… (active threads in that project)                                  | `set` that project to the picked thread, with the question below           |
| a designated orchestrator                                     | Archive orchestrator (T3's Archive item, renamed)                                                      | Archives the thread and clears its project roles. Its main role is Offline |

The submenu leaves out archived and settled threads. A thread outside the workspace may be designated main: the
web asks first, and the server moves it into No project.

**The question.** Designating a thread while the slot holds another asks **Settle the current orchestrator
`<title>`?** with **Settle**, **Keep both** and **Cancel** (Cancel and Escape close it and change nothing). The same
question covers a project slot. When the thread comes from outside the workspace, the dialog also says it moves
to No project first and names each role the move ends. A thread that cannot move (it has a worktree, or files in
its folder) is refused with the reason, and the person is told to copy it into the workspace first. With the slot
empty and the thread inside the workspace, nothing is asked.

Settle and Delete are T3's own thread actions. Settle, Archive and Delete end the role through the cleaner above.

### Project orchestrator offers

The main orchestrator's tool `banneret_project_orchestrator` raises one offer for a
project that has become heavy (3 agents started there, 2 agents over 2 days, or 2 chats with watched pull
requests) and refuses a light project, one that has an orchestrator, one the person said Never to, a second open
offer, and a project declined with Not now until it grows heavier. The web app shows it as a card at the end of
the main orchestrator's chat, read again every 20 seconds: **Create one**, **Use an existing chat** (only when the
project has one), **Not now** and **Never for this project**. Only the person's session answers, and that click is
the only designation; an agent's `set` of a project slot is refused. An answered card shrinks to one line for a
day, while the answer still holds. After Never, the menu of each of that project's threads has **Offer a project
orchestrator again**, and so does the project's menu in the grouped sidebar. The app keeps the list read for each
workspace with a main orchestrator, so the item is there on the first click
[apps/web/src/banneret/threadMenu.ts]. The server's list also gives each project orchestrator's status,
running agents and last report (the newest open item it raised, tagged with its project) and suggests demoting
one after 14 days with no agents and no report. The main orchestrator's chat shows each suggestion as a card with
the reasons, **Demote** and **Keep**. Demote leaves the thread an ordinary thread; Keep asks again after another
14 quiet days ([PRD-ORCH-thread-header](../prd/PRD-ORCH-thread-header.md) R34 to R39)
[apps/web/src/banneret/ThreadProjectOffers.tsx] [apps/web/src/banneret/projectOfferMenu.ts].

### Moving a thread

The thread menu's **Move to…**, the `thread.move` shortcut (mod+alt+m) and the command palette's **Move thread to…**
open one searchable picker in the command palette's shape. It lists only places on the thread's machine, grouped by
workspace: Default first, then the others in name order; in each, **No project** first, then its projects in name
order. Archived projects and workspaces the person has not joined are left out. The current place is checked with
**Current** and cannot be picked. Typing filters on place and workspace name; the arrow keys skip the current place
and refused rows; Enter moves; Escape closes. There is no confirmation: the toast **Moved to `<workspace> · <place>`**
offers **Undo**, which moves the thread back through the same move call and never copies: if going back would
copy (the thread has files in its own folder), it says so and leaves the thread where it is. A copy's toast offers
**Open the copy**. Enter waits for the server's answer for the row; a copy is made only on a second Enter, once the
footer reads **Copy here**. Enter that confirms an IME candidate does not choose a row.

When the picker opens it plans once per other workspace; a refusal there is shown once on the group label and the
group's rows are dimmed and skipped. The highlighted row is planned when it is highlighted: a refusal shows at the
end of that row, and a copy or an ended role shows as one muted line under it, with the footer reading **Copy
here** for a copy. A workspace the person may not move into without the environment-maintain scope shows
**Workspace access required**; one with thread moves turned off shows **Moving threads is off here**.

The picker ends with a group **Another machine** holding **Continue on another machine…**. It opens upstream's
handoff dialog for the thread (a move to a linked machine, with its conversation and Git work) and closes the
picker. The row shows under the thread menu's own conditions: the thread is not already moving, this person may
move threads over links, and no turn is running. Searching "machine" or "continue" finds it
[apps/web/src/banneret/ThreadMovePicker.tsx] [apps/web/src/banneret/threadMoveStore.ts].

### What a move leaves behind

T3 hides the old copy from lists and search, opening it jumps to where the thread continues, and a scheduled task
that sends to it is switched off the next time it runs. On top of that, in the web app:

- **Needs you** lists those tasks under **Paused after a move**, per thread, each with **Recreate on `<machine>`**
  and **Delete task**. Recreating makes the same task on that machine, sending to the moved thread, then deletes
  the one here; if it cannot be made there, the row says so and stays. Webhook tasks are not listed
  [apps/web/src/banneret/MovedTaskNeeds.tsx].
- When a move the app watched finishes and left such tasks, a toast says how many, with **Review tasks** and **Show
  old copy**. It also says the main orchestrator role went along when the app is connected to the other machine and
  that machine holds it. A move that left none adds nothing [apps/web/src/banneret/MovedThreadToasts.tsx].
- A shown old copy stays open instead of jumping, with a notice in place of the composer: **Hide again** and
  **Open on `<machine>`** [apps/web/src/banneret/oldCopy.tsx].
- In **Move to…**, the main orchestrator's footer says the thread stays the main orchestrator.
- For Default's main, **Continue on another machine** says **Your orchestrator role moves too**
  [apps/web/src/components/chat/ThreadHandoffDialog.tsx] [apps/web/src/banneret/MoveFollowUps.tsx].

### Following a move

An orchestrator thread uses the ordinary handoff to another machine. A project role can follow the
handoff, and so can Default's main. A company's thread arrives without the main role, which the person can give it
with **Make my main orchestrator** on the destination.
[apps/server/src/banneret/handoffGuard.ts] [apps/server/src/banneret/OrchestratorRelay.ts]
[apps/server/src/banneret/defaultRoles.ts].

- **The relay record.** In a company, every role set here is also written to the relay's record for the person
  (`main`, or one per repository), naming this machine and the thread. A relay without the routes answers 404 and
  changes nothing. The machine keeps acting on its own `orchestrators.json`; every five minutes, and after a
  settle, archive, delete or move, it brings the two alike. It removes a record naming a thread it no longer holds,
  and publishes a role the relay lacks. It never replaces a record naming another machine unless the person just
  set the role here.
- **A role the relay refuses.** A refusal is a 4xx answer to the write that is not retryable, other than a moved
  revision (412) or a refused sign-in (401). A full list of records (409 `capacity`) is one whatever the answer says.
  - When a person or an agent has just set the role, the change is undone and they are told "The relay refused this:
    you have too many orchestrator records.", or "The relay refused this:" and the relay's own message. The slot
    holds what it held before, a thread that **Create** had just made is deleted, and a replaced thread is not
    settled. A thread that had moved into No project to take the role stays there, and a project role the move ended
    stays ended.
  - When a background sync publishes a role the relay lacks, the role stays on this machine, unpublished. The
    refusal is logged once and kept in `<stateDir>/banneret/orchestrator-refusals.json`:

    | State   | Event                                                          | Next                     |
    | ------- | -------------------------------------------------------------- | ------------------------ |
    | none    | the relay refuses a publish nobody just asked for              | refused, logged once     |
    | refused | a sync, also after a restart, finds the same thread and record | refused, nothing is sent |
    | refused | the role names another thread, or the relay's record changed   | the role is sent again   |
    | refused | a person or an agent sets the slot                             | none: the role is sent   |

    [apps/server/src/banneret/relay/Designations.ts] [apps/server/src/banneret/OrchestratorState.ts]
- **The request card.** An agent's `t3_thread_handoff` is refused at once when the thread's folder is not a Git
  repository with a commit. Otherwise a card opens in the thread, starts on the machine the agent named when that
  machine can take it, and asks the linked machines again each time it is opened. It lists only linked machines,
  one per name unless two of that name can both take the thread. While it waits, the thread shows that it needs
  the user [apps/web/src/components/chat/HandoffRequestCard.tsx]
  [apps/server/src/orchestration-v2/ProjectionStore.ts].
- **Which project.** A thread with a Git remote goes to the project there with the same repository. A thread
  with none offers every project on the other machine and its No project, asked of that machine, whether or not
  this app has seen them. A thread in a project may continue in No project, unless it is a Solo workspace's
  [apps/server/src/peer/handoff/ThreadHandoff.ts] [packages/client-runtime/src/handoffRequest.ts]. The list
  filters by name or folder as the person types. No project is in it once: a project that is an earlier No
  project folder on that machine, such as T3 Code's `~/.t3/scratch`, is left out (what counts as one is in
  [ui-layout.md](ui-layout.md)).
  - In a list read from a linked machine, a project that another workspace claims is left out, by the same rule
    that would refuse the move, and so is No project for a Solo workspace's thread. The app then adds no project it
    merely knows there to a company's or Solo workspace's list, or to one that was cut. When nothing is left, the
    machine cannot be picked and says why [apps/server/src/banneret/handoffChoices.ts]. Before the machines are
    linked, or when the other machine's list cannot be read, the app still offers the projects it knows there. So
    does the mobile app for a list without No project.
  - A company's thread, No project included, may go only to a machine the company's relay lists. Any other machine
    is shown greyed with the reason, and the move is refused before anything is sent: a move sends the thread's
    files ahead of the import [apps/server/src/banneret/handoffGuard.ts].
- **A new project.** Over a full-access link, a Default thread with no remote may also choose **New project on `<machine>`**, under a name
  that starts as its own project's. The other machine makes a folder for it in its folder for new projects, puts
  the repository there with its uncommitted changes, and the thread works in that folder. Nothing is made until the
  move passes that machine's checks. A company's or a Solo workspace's thread is not offered it, since the new
  project would belong to neither [apps/server/src/banneret/handoffDestination.ts]
  [apps/server/src/banneret/handoffGuard.ts].
- **Before the move.** Where the workspace asks for a confirmed device, only a verified person can start a
  handoff for a thread that holds a role. A thread
  with a handoff in progress cannot be designated main. A thread holding a company role moves only
  when the relay's record names it. The Hub
  publishes it first. Otherwise the move is refused before anything is packed: "`<company>`'s relay can't keep an
  orchestrator across machines yet…" or "Could not confirm this orchestrator with `<company>`…". A Default role
  needs no relay and holds nothing back. A company thread keeps to its
  workspace (the existing rule). A No project thread offers the other machine's No project as its one
  destination, in the same workspace.
- **Whose the thread is.** The sending machine decides it from the workspace claims as the move is sent: a
  company's, or the person's own (Default or Solo). A thread whose owner cannot be told stays. A company's thread
  lands only in that company's project or No project, from a machine its relay lists. The person's own thread
  lands in any project that no company owns, or in No project, whatever companies either machine has joined, and
  over a link that records no machine. The receiver refuses it when its copy of the claims says a company owns
  the folder or repository it comes from. A move that names no owner is refused on a machine with a company
  workspace. A workspace the person left counts for nothing.
- **On arrival.** The machine the thread lands on checks the sender against its own record of the link, never the
  payload's claim; with no record of the sending machine no role follows and a company's thread is refused. It
  reads the relay record for the project role and checks the destination repository. After the
  import, it rewrites that role with the revision it read before and installs it after relay
  confirmation. A changed record or unreachable relay leaves the imported thread without the
  project role, and a retry can finish it. A company's MAIN is a separate choice. After arrival a verified
  person on this machine can use **Make main**, and any existing main stays in place until the
  person makes that choice. A No project thread lands in this machine's No project, with its workspace
  recorded. The company must be joined here and its relay must list the sending machine. The import tool
  applies these checks to every move that arrives over a link.
  [apps/server/src/banneret/agents/mcp.ts] [apps/server/src/banneret/handoffGuard.ts]
- **Default roles.** With no relay to say who holds them, the sending Hub does. With a thread that is a Default
  orchestrator it sends a statement naming both machines, the thread and its roles, good for five minutes and
  signed with the key the link's pairing proved. Over a link below full access, or with a statement that does not
  check out, the thread lands without a role.
  - A **project** role is stated with its repository. The destination takes it as it takes a company's: for the
    same repository, into a free slot, asking first only where a safeguard does; a project that already has an
    orchestrator there refuses the move.
  - The **main** role is stated only when a person started the move: in the app, or by approving the agent's
    request. A restart of the source Hub before the thread has left drops that, and the role stays behind. The
    thread moves whatever happens to the role:

    | The destination's Default main                  | On arrival                                                      |
    | ----------------------------------------------- | --------------------------------------------------------------- |
    | none, or the thread this one was moved from     | the moved thread is main                                        |
    | another thread, also one that is Offline        | a card asks: **Approve once** moves the role, **Deny** keeps it |
    | the card goes unanswered, or main changes first | the destination keeps what it has                               |

    The card asks even on a machine with no safeguard. It sits in the moved thread and in **Needs you**, and only a
    person's session can answer it. It is held in memory: a restart of the destination drops it. An import sent
    again does not bring the role a second time.
    [apps/server/src/banneret/defaultRoles.ts] [apps/server/src/banneret/OrchestratorRelay.ts]
    [apps/server/src/banneret/plugins/approvalHandlers.ts]
- **A No project thread's files.** The sender packs the whole history of the thread's repository, since No
  project there holds no clone to build on. The thread's new No project folder becomes that repository, on the
  same branch with the same uncommitted work, with no remote set. A history over the 50 MiB a handoff carries
  is refused. [apps/server/src/banneret/handoffDestination.ts] [apps/server/src/peer/handoff/HandoffGit.ts]
- _Agent decision, pending review:_ the moved repository arrives without a remote, so a machine never gets a
  push address from the other side of a link.
- **At `departed`.** The source's thread counts as inactive, so Take and hand-offs no longer reach it.
  A project role follows once the relay confirms the destination holder, or in Default once the destination takes
  it. A Default source gives its main up once the destination names the moved thread as its own, asked at once and
  then every five minutes. Otherwise the source keeps its offline MAIN until a verified person clears or replaces it
  there.
- **A moved thread is local** when it arrived over a full-access link or its person adopted it: memory, the
  Memory value, tool levels, the plugin session and discovery follow the machine's own rules. A thread a linked
  agent started stays linked, and one moved over a link below full access stays fenced until adopted
  [apps/server/src/banneret/linkedThread.ts].
- **Other machines.** A machine with no main of its own shows the main the relay names on another machine
  (see "The sidebar row"). Setting up a main here, by **Create my main orchestrator** or by picking a thread,
  first asks **Settle the main orchestrator on `<machine>`?** with **Settle**, **Keep both** and Cancel; the
  server requires an answer from a verified person. The relay record names the device that replaced
  the role. Its signature authenticates the device, and the current relay contract carries no
  independently verifiable person approval. The previous machine keeps its MAIN and shows
  **Conflict**. A verified person can clear the role on that machine or explicitly set MAIN there
  again. Project roles still reconcile separately.
- **Other machines, in Default.** For a verified person, a machine with no Default main asks every machine it links
  to, over `GET /api/links/default-orchestrator`. That answers a full-access link only, with the thread id of its
  live main and nothing else, and only while Linked environments is on. A link goes one way, so only the machine
  that made it sees the other. A machine that stops answering shows as offline until this Hub restarts. Setting up
  a main here asks **Set up a second main orchestrator?** with **Set up here too** and Cancel; nothing settles or
  replaces the other, and Default shows no **Conflict** [apps/server/src/banneret/defaultRoles.ts]
  [apps/web/src/banneret/threadMenu.ts].
- **Remove machine.** In Machines, the first click on **Remove** for a machine the relay names as a holder shows
  that orchestrators live there and offers **Move them first**, which opens upstream's handoff dialog for the
  first of them when this window is connected to that machine. **Remove for good** still works
  [apps/web/src/banneret/MachinesDialog.tsx].

Not built: carrying the role's other state (Memory value, tool levels, lease entries) and the summary, hiding the
stale source copy, waking a dead machine
→ [PRD-ORCH-move-thread-to](../prd/PRD-ORCH-move-thread-to.md) R3.

**Agent decision, pending approval.** The server marks a project with `legacyScratch` when its normalized saved
path exactly matches the `scratch` folder under the server account’s `.t3` directory. The server recognizes
the directory by its home-relative path and its canonical path, even when `scratch` is missing. Discovery
skips those roots and their descendants before probing them and uses the same exact comparison for resolved
paths. Case differences preserve ordinary projects on every platform, including when a separate volume
contains both spellings. The sidebar and the Move to… picker show saved scratch threads under **No project**.
The scratch service refuses to create a **No project** folder or record when its configured base is the
account’s `.t3` directory or any of its descendants. This includes paths through symlinks and descendants
that have yet to be created.

An ordinary project named No project appears as **No project (project)**. The row's tooltip and accessible
description give the project's full path, and only projects whose names collide within a workspace show their parent
folder. [apps/web/src/banneret/ThreadMovePicker.tsx] [apps/web/src/banneret/threadMove.logic.ts]

The move is also a service method with three WS calls and one agent tool (`banneret_thread_move`).

`plan` decides, and `move` and `copy` act on what `plan` decides [apps/server/src/banneret/ThreadMove.ts:141-172]:

| Thread is…                                                                             | `plan` says | Reason or effect                                                                                                                      |
| -------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| archived                                                                               | refused     | Restore this thread before moving it.                                                                                                 |
| already in the target, and nothing of an earlier move is left                          | refused     | This thread is already there.                                                                                                         |
| already in the target, but its scheduled tasks or a role did not follow                | move        | Asking again finishes the move: the tasks move, the roles end                                                                         |
| in its old project, with the target's folder already its own (an earlier move stopped) | move        | Asking again skips the folder step and finishes. That folder is the root, the move's worktree, or the No project folder made for it   |
| in a worktree, or in a No project folder that holds files, and the target is a project | copy        | A move would leave its own folder behind. An untouched worktree a move made does not count, nor `node_modules` in a No project folder |
| in a project's own folder, or in an empty No project folder, and working               | refused     | Finish or stop the current turn first. (Unfinished runs, queued runs and open requests count)                                         |
| in a project's own folder, or in an empty No project folder, and idle                  | move        | Keeps its id, history and provider session record                                                                                     |

**An agent moving its own thread.** An agent's `banneret_thread_move` runs without an approval card and adds no
**Needs you** item; there is no company lock for moves. It keeps every rule on this page, and an agent moves
only within its own workspace. **Agent decision, pending approval:** a move in a turn that answers another
agent's question is refused, because that turn is not the person's and such a move used to be held. The calling
turn is the thread's unfinished work, so a `move` of the caller's own thread that `plan` would allow once that
turn ends is kept for the turn's end. The agent reads `Will move when this turn ends.` When that run ends,
however it ends, the same move runs again through the same handler, which checks the thread's lease, its
workspace and every row above again. A failure is logged and the thread stays where it is, for example when a
queued message already started the next run. A thread keeps one such move: a later one replaces it. Kept moves
are saved in `turn-end-moves.json`, so a restart keeps them, and a turn that ended while the Hub was down runs
its move at start; a run that cannot be read leaves the move kept until its end event. Any other unfinished
work refuses at once, as does every move of another thread that is working
[apps/server/src/banneret/agents/threadHandlers.ts] [apps/server/src/banneret/agents/turnEndMoves.ts]
[apps/server/src/banneret/plugins/approvals.ts].

The copy rule looks at the thread's **own** folder only. Uncommitted changes in a project's shared root belong to
every thread of that project, so a move leaves them where they are, and a copy would not carry them either.

**A move into a project that asks for worktrees makes one.** When the project's new-thread workspace is
**New worktree** (its own setting, the machine's, else its `t3.json`), the move creates a worktree of it on a new
branch `banneret/move-<thread>-<project>-<random>`, from the branch the project's checkout is on (from the remote's
copy when new worktrees start from origin). The thread works there. The project's checkout is used instead when its
folder is not a Git repository on a branch with a commit, or the project tracks repositories of its own. If the
worktree cannot be created, the move is refused and nothing changes. A later move of that thread is still a move
while the worktree is untouched (on its branch, no changed or new file, every commit also on another branch), so
**Undo** works; the worktree stays on disk
[apps/server/src/banneret/moveWorktree.ts] [apps/server/src/banneret/moveWorktree.test.ts].

**The setup script runs when a person's Move to… made the worktree.** The project's setup script starts in it
once the move is done, with the same runner, terminal and setup card as a new worktree thread. A script that
fails leaves the thread moved, and the card reads **Worktree ready, setup script failed**. A script that does not
run alongside the agent holds back sending until it ends. Nothing else that moves a thread runs it: an agent's
`banneret_thread_move`, a linked machine's, a copy, and a thread arriving from another machine. A thread that a
link below Full access started never runs it
[apps/server/src/banneret/moveSetupScript.ts] [apps/server/src/banneret/ThreadMove.test.ts].

`plan` also lists the roles a move ends. A main role ends when the target is neither No project nor a project of
that workspace; a project role ends when the target is another project [ThreadMove.ts:84-117]. The picker names
each ended role on the highlighted row: "This thread stops being your main orchestrator for `<workspace>`." or "This
thread stops being the orchestrator of `<project>`." [apps/web/src/banneret/threadMove.logic.ts].

**On one machine a move into No project never changes where the thread works.** It keeps its folder (a worktree,
a No project folder in any root, or the old project's root), so provider state keyed by the working folder
survives. Only the project and the workspace owner change, and no No project folder is made for it
[apps/server/src/banneret/ThreadMove.ts].

**A move to a project's root, inside the thread's workspace, is T3's own move**
(`ThreadWorkspaceService.moveWorkspace`), after every check above. One command changes the project and the folder
and ends live provider sessions, then the scheduled tasks follow. While the last turn's checkpoint is still being
saved, `plan` refuses with "This thread is still saving a checkpoint. Try again after it finishes.", and a move
kept for a turn's end waits up to five minutes for it first. T3's other refusals come after "Could not move the
thread.": a subagent's thread, a thread handed to another machine, an archived project, or a project folder that
is gone [apps/server/src/banneret/ThreadMove.ts] [apps/server/src/banneret/agents/turnEndMoves.ts].
**Agent decision, pending review:** these T3 refusals apply to Move to… and `banneret_thread_move` as they do to
T3's Move to project.

Every other **move** (into No project, into a new worktree, into a project of another workspace) changes the
thread's folder, then its project, then its scheduled tasks. All moves run under the designation lock
[ThreadMove.ts]. Every state below is one that the same move, asked again, continues from:

| State                                  | Event                                                                                        | Next state                                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| A: old project, old folder             | folder command (`thread.metadata.update`: the target's root, or its new worktree and branch) | B; live provider sessions end and the next turn continues from a summary of the conversation             |
| B: old project, the target's folder    | project command (`thread.project.adopt-folder`)                                              | C: target project; the thread works in the root or the new worktree, or for No project where it did      |
| A                                      | project command fails                                                                        | A: the old folder and branch are written back, and the error is shown                                    |
| B (a move that stopped here)           | project command fails                                                                        | B: the old folder is no longer known, so nothing is written back; asking again tries the project command |
| B                                      | the server stops before the project command                                                  | B; asking again skips the folder command (and makes no second No project folder) and finishes            |
| C: target project, tasks not yet moved | scheduled tasks of the thread move to the target project                                     | D: done                                                                                                  |
| C                                      | the task move fails, or the server stops before it                                           | C; the error says the thread moved but its tasks did not. Asking again moves them, and ends the roles    |

A thread with work in its own worktree never takes this path. A **copy** forks the thread from its latest stable run (the original
shows a "Conversation fork" divider that opens the copy), then moves the fork with these steps; a fork that
cannot be placed is deleted. The copy starts a turn from the portable hand-off of the original's context
[docs/user/portable-handoffs.md]. The original stays where it is.

When a designation needs a thread from outside its workspace, `set` with `moveIn` runs the same move into No
project, under the lock it already holds, and refuses when `plan` says copy or refused
[Orchestrator.ts:200].

#### Moving to a workspace

**Kind:** agent decision. **Basis:** stated intent, pending approval of this wording.

The WS plan and move calls accept `destinationWorkspace` with `environmentId` and `workspaceId` (use
`personal` for Default), together with a null `projectId`. The destination is that workspace's No project. It
preserves the thread id, history, branch, and working folder. The server checks its machine id before looking up the destination.
Moving across workspace scopes requires `environment:maintain` in the authenticated session, in addition to the
RPC's orchestration scope. An Enterprise workspace requires configured enrolment and member admission on that
machine. The server uses the same membership resolver as the agent thread list and checks both ends. The menu and
orchestrator designation RPCs pass the authenticated session to the same guard. Agent and scheduled calls
without a session can move within their workspace and receive a refusal if a move would cross workspaces.
Scratch promotion also verifies the scope of each thread it would adopt. **Move and copy threads** settings
apply in both workspaces.
[apps/server/src/banneret/workspaceThreadMove.ts]

| Thread state                                                  | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No project                                                    | The machine replaces the thread id's scratch owner. When workspaces exist, the sidebar waits for the ownership snapshot before showing scratch threads; without any, it lists them as upstream does. The snapshot entry decides; a thread it does not name yet follows its shell hint, which the server sets when it creates a thread for a named workspace. A thread that leaves scratch loses its saved scratch owner and the server clears its shell hint. The same membership is used by thread and orchestrator guards.                                                                                                                                                                  |
| A project thread, or a No project thread of another workspace | The thread joins this machine's No project home, keeps its working folder (its worktree, or its project's root), and the machine records the target workspace as its scratch owner first, so the thread is never in another workspace's No project while it joins. The home is one project for the machine; the owner, kept per thread, decides which workspace's No project a thread is in. Scheduled tasks follow it into the home. A move never makes a project for the folder. Without a No project home on the machine the move is refused with "No project is not set up on this machine yet."; a move never makes the home. A No project thread in an earlier root only changes owner. |
| The main orchestrator crosses a workspace boundary            | A verified person session is required.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Holding a company task lease                                  | The move is refused with “Release the task first”. Agent takes and company-tool claims record the thread locally before the claim goes out, whether or not the chat links to the task. A confirmed release, a withdrawal, or the source saying the person no longer holds the task removes the record.                                                                                                                                                                                                                                                                                                                                                                                        |
| Archived, or still working                                    | The move is refused. Restore the thread or finish or stop its turn before trying again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Already in the target workspace with work left from the move  | Asking again clears obsolete orchestrator roles and catches up scheduled tasks. Otherwise the server says the thread is already there.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

[apps/server/src/banneret/ThreadMove.ts] [apps/server/src/banneret/ScratchOwnership.ts]
[apps/server/src/banneret/Workspaces.ts] [apps/web/src/banneret/threadMenu.ts]

### The sidebar row

A company workspace shows one row above Today, and Default shows one above its projects; a named Solo workspace
shows none [apps/web/src/banneret/EnterpriseSidebarRows.tsx:107-110] [apps/web/src/banneret/PersonalRows.tsx]. The row reads the
saved designation on mount, on reconnect, and when its workspace receives an invalidation on the
`leases.orchestratorChanges` WebSocket subscription. A server save signals the workspace after the file is
renamed. While a window is catching up, saves to its workspace coalesce into one pending invalidation.
While the main is active the row reads **Orchestrator**, with the thread's title in its tooltip and its status
(Working, Waiting or Needs you) at the end, and the sidebar's thread list leaves that thread out while the row
shows it [apps/web/src/banneret/sidebarOrchestrators.ts]. The command palette still finds it.
A project's orchestrator is shown the same way, once, as an **Orchestrator** row under its project's folder header
while the folder is open [apps/web/src/banneret/ProjectOrchestratorRow.tsx]; with the folder closed it has no row and
the list leaves it out as well; without folders, it stays in the list with its tag.
When this machine has no main and the person's main is on another of their machines, as the company's relay names
it or, in Default, as a linked machine says, the row reads **Main orchestrator · on `<machine>`** instead, with
**· offline** when the relay has not heard from that machine in 90 seconds or the linked machine does not answer,
and a button **Set up here instead** that opens the usual setup card. The row opens the
thread on that machine only when this window is connected to it; nothing wakes or replaces it
[apps/web/src/banneret/OrchestratorElsewhere.tsx].
An empty slot shows **Orchestrator** before the first answer and **Set up orchestrator** after deferring,
declining, or clearing a main. If the main thread is settled, archived or deleted, the row shows **Offline**
and refreshes the designation without waiting for a click. Clicking the row reads the designation and opens the thread or
the setup card. The row is hidden for people whose admission is `outside`.
[apps/web/src/banneret/MainOrchestratorRow.tsx]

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
| Left alone by T3's automatic settlement                           | yes                                        | yes                                     | [ThreadSettlementService.ts:361, 384-389]                                                                         |

**Default.** A Default main or project orchestrator gets the settlement skip, the thread menu items and the memory
features: the memory strip, review cards, workflow review and the reminder watcher read the Default designations
when a thread belongs to no workspace [apps/server/src/banneret/plugins/workspace.ts:20-31]. The company ones do not
apply: `banneret_pause` (pausing is a company control), the `projectOrchestratorFor` marker, `memory.targets` (the
receiving targets for imported memory) and the company agent tools in a No project folder, which follow the
company's main only [apps/server/src/banneret/agents/pause.ts] [apps/server/src/banneret/OrchestratorThreadList.ts:28-50]
[apps/server/src/banneret/lease/LeaseService.ts:860-870] [apps/server/src/banneret/agents/AgentRelays.ts:113-123].
The setup card has no wake row in Default.

### Agent tools

A thread’s tool access level controls these tools. A read-only thread cannot write. The local and linked
handlers check the named thread’s runtime and interaction modes against the caller’s ceiling [apps/server/src/banneret/agents/mcp.ts]
[apps/server/src/banneret/agents/handlers.ts:368-390]:

| Tool                    | Input                                                                                                                                                                                                | Effect                                                                                                                                                                                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `banneret_thread_move`  | `action` plan, move or copy; `projectId` (null is No project); `threadId` (this thread for local calls if omitted); optional `environmentId`                                                         | `plan`, `move` and `copy` of "Moving a thread"; a local move of this thread waits for its turn to end                                                                                                                                                                  |
| `banneret_orchestrator` | `action` get, set, clear or create; `workspace` (optional: the caller's own workspace, by id); `projectId`; `threadId`; `replace`; `moveIn`; optional `environmentId`                                | `get` reads designations. `clear` removes a project role only from its holder. Each local main set or clear, including Keep both, requires a verified person’s approval. Linked project replacements require `replace: keep`, which leaves the previous thread active. |
| `banneret_open_item`    | `action` create, update, list or close; `id`; `title`; `kind` answer, approve or decide; `project`; `show` open, closed or all; a briefing entry: `happened`, `findings`, `options`, `done`, `links` | See [Open items](#open-items)                                                                                                                                                                                                                                          |

The `get` action reads without approval or importing pending transcripts. Same-machine local threads receive
the full designation view for their workspace. It returns `main: null` for an empty
slot. An inactive main is retained and reported as offline. A single three-second deadline
covers the access check and the read. On timeout, the tool returns a plain tool error with "Could not read the
orchestrator in time." When only a remote company main is designated, `get` returns its thread ID as `main` and
its environment as `mainEnvironmentId`. A local main takes precedence. Main setup starts with a person,
and main set and clear require that person's authorization even under Auto or Always. The person can
ask from their authenticated session or authorize an exact change relayed by their agent. Device confirmation
applies when workspace policy requires it. With workspace approvals off, agents can set and clear project orchestrators in their own workspace without a card.
With approvals enabled, these changes require exact-call approval. A `set` call has five seconds to check
access, obtain any required approval and execute. On restart, the Hub revalidates pending project designations
that can proceed with approvals off. A set that starts executing also has a five-second execution deadline.

#### Organization across linked environments

Passing a different `environmentId` sends the request to that machine. Supply a destination `threadId`.
For `banneret_orchestrator`, supply `projectId` and use `set` or `clear`. The designation result includes only
that project slot. The project write preserves the other stored slots. Setting, clearing or creating the
main requires a verified person session on the destination.
With workspace approval policy enabled, each linked organization write needs fresh person approval for
that action and destination. Planning a
move reads the destination. The receiving machine verifies the approval in the signed request before
changing a role or moving or copying a thread. Setting an occupied project slot requires `replace: keep`,
which leaves its old holder active.

The origin checks the caller’s main designation before signing. With person authority enabled, it checks
the active run’s initiating message as well.
The active turn must start with the person's message. A self-queued continuation follows the recorded
sending turn back to that message. Relay, guest and linked messages are refused along the chain.
The origin checks the run revision again before signing and before handing the approved request to the linked transport. The destination checks the signature,
environment, expiry and write ceiling against the active incoming link. The pairing handshake binds the
origin’s signing key to that session. With device confirmation enabled, a confirmed device on the
destination confirms the incoming link in **Settings → Access**. Confirming an active incoming link lets local organization tools recognize the threads
started by that exact pairing as the person's own, including after the link ends. Without device
confirmation policy, linked organization uses the authenticated Full-access pairing and its recorded
signing key, with the target restricted to that link's own threads.

The destination checks that the thread and project belong to the same eligible workspace and that the
thread belongs to the person on that machine. A company also needs a configured member on the destination
and the relay’s `workflow.featureLocks.linkedOrchestratorWrites.enabled` set to `true`. With no company
setting, company workspaces refuse the operation. A company main can act only for the same company member
on the destination. The destination refreshes repository ownership and checks the company opt-in again
before it moves a thread or updates a project designation. It consumes a valid signed request before
deciding its outcome, including a no-op. Requests expire after 30 seconds.
A linked move approval includes every orchestrator role the thread held when the move was planned,
including MAIN, and identifies the project roles the move would remove. The destination compares both
sets before moving. If either set changes, the move waits for a new approval. Linked moves keep MAIN.
The source checks the run revision again after opening the connection and before each send.
The destination confirms the pairing is still authorized when committing a role change.
The ownership check refuses the operation if Git fails or times out. A confirmed ordinary folder or
a repository with no remotes can belong to Default if no workspace claims it.
Before a write, it records the attempt with the verified origin thread and paired device. It updates that
record on completion or if the outcome is uncertain.
[apps/server/src/banneret/agents/linkedOrganization.ts]
[apps/server/src/banneret/linkedOrchestratorProof.ts]
[apps/server/src/banneret/personSession.ts]

With workspace grant policy enabled, an agent's default reach is **its own workspace and No project**.
Its workspace is the one its thread's project belongs to;
for a No project thread, its stored workspace, with Default as the fallback. A thread of a named Solo workspace has
none and can only use No project. `banneret_thread_move` refuses a target project of another workspace, for `plan`
and `copy` as well as `move`, and `banneret_orchestrator` refuses another workspace, `get` included, with "Agents work
in their own workspace (`<name>`) and No project only." A copy an agent asks for is recorded as made by an agent
through MCP, not by a person in the app. A person's menu has no such limit. Agent thread lists filter to the
caller's workspace before counting or paging. Direct reads and actions on a thread outside that workspace
return the same not-found result as a missing thread. A thread hidden from every agent (a personal persona chat,
a thread it delegated, or a No project thread nobody has assigned) still reaches itself, but cannot fork, merge back,
or move itself [apps/server/src/banneret/agentWorkspaceThreads.ts].

These limits apply to a tool call over any transport. An HTTP call carries the server's own unlimited services, so
the Hub gives its limited ones to every call, not only to the tool when it is registered. Upstream's tools get the
limited view of threads, search, scheduled tasks, workflow runs, milestones, thread moves arriving from a linked
machine, and thread groups sent to one. The Hub's own tools get the limited view of threads and search
[apps/server/src/banneret/callOverrides.ts; apps/server/src/banneret/agents/transport.ts].

With no workspace policy, authenticated local agents can list, read, and act on eligible threads in every
local workspace on the same machine. Peer links operate within their assigned access level. An authenticated
Full-access link can reach eligible threads by ID across workspaces, including their transcripts. Read-only links
can reach only the threads they started.
No device confirmation or cross-workspace grant is needed for those operations. The tool and target still
have to fit the caller's runtime mode, and Enterprise actions that require relay membership still check it.
No project threads stay hidden from agents while their ownership is unreadable. A person can list and remove
saved grants in Settings while grant enforcement is off.

The following grant and confirmed-link paths are dormant until a company role's [safeguards](safety.md#safeguards) turn them on. With those
mechanisms enabled, a Full-access link can reach a named thread beyond its own link's threads only with the
applicable owner confirmation and a signed agent-thread request from its host, or an authenticated
calling-thread grant.
[apps/server/src/banneret/agentWorkspaceThreads.ts; docs/internals/05_remote.md:24-39].

Cross-workspace thread access with the grant mechanism enabled depends on who is calling:

- **A thread a person granted.** `thread cross-workspace grant <thread>` asks for access. A confirmed device signs
  the exact request in Settings → Environments → Cross-workspace access. An operator enrolls the device's public
  key with the separate grant authority; the browser keeps the private key. Every read verifies the approval
  against the enrolled key and the authority's current revision, so a row written straight into the server's
  database gives no access. Unsigned or invalid rows show as **Unconfirmed**. A signed grant lets that one thread
  list, read, message and wait on threads in every workspace here, and take every other thread action the workspace
  check guards, such as interrupt, fork and merge back. `thread cross-workspace revoke <thread>` removes access at
  once, and `list` shows the active grants. The command is not shown in `thread --help`. No MCP tool grants or
  revokes. Threads the granted thread starts or delegates to are not granted. If the grants cannot be read or
  verified, nothing is granted and each thread keeps its own workspace
  [apps/server/src/banneret/crossWorkspace.ts; docs/banneret/grant-authority.md].
- **The local CLI.** `thread list`, `thread show` and `thread send` reach local threads in Default and company
  workspaces. A `thread send` to a thread waiting on a question answers it, under the same rule. Enterprise access
  and MCP launches into Enterprise projects require a current member response from the enrolled relay. The CLI
  resolves an existing thread's workspace from its project or its No project owner. If Git confirms that the project
  folder has no repository or remote, the CLI uses the folder's claim. When a repository claim could apply, the CLI
  requires a verified identity or a confirmed absence. Threads started through Full access links are eligible even
  after their pairing ends. Threads from links with less or unknown access and threads shared with a guest are
  excluded. A named thread whose workspace or current membership cannot be checked returns the reason and where
  to fix it. The Hub checks again under the write lock for a send and after a wait before returning its result. If
  it cannot look up the CLI session's workspace scope, it refuses the request. Pass `--workspace <id|personal>` to
  narrow the command. Listing still filters by the selected project. Text rows show the workspace name between
  status and title. The JSON output keeps the thread fields. Show and send resolve a thread ID without switching
  workspaces. An explicit mismatch says the thread is in another workspace.

  `t3 workflow` follows the same rules for runs, with the same `--workspace` flag. A run is reached through the
  threads it and its child runs name: all of them must pass. A run that names no thread belongs to no workspace and
  shows with any `--workspace`. Once a workspace is set up, a run naming a thread that is not on this machine
  (deleted, or on a linked one) is hidden, because it cannot be placed. With none set up and no `--workspace`, every
  caller but a link sees such a run, and such a scheduled task. Starting a run, hooks, the store and a signal sent to
  a channel are not limited by workspace.

  The CLI binds this access to its short-lived session, renewed each minute while the command runs and revoked at
  the end. `feedback`, other MCP clients and peer links keep their own workspace rules. CLI sessions cannot confirm
  a device or grant, or change MAIN
  [apps/server/src/banneret/localThreadCli.ts] [apps/server/src/banneret/workspaceThreadListFilter.ts]
  [apps/server/src/banneret/scopedTasksAndWorkflows.ts].

- **An incoming Full access link the person confirmed.** Calls from a linked agent thread can list, read, send,
  wait and interrupt a running turn in Default and company workspaces. Interrupts respect the target's runtime and
  interaction mode limits. The sending Hub signs the request and its thread assertion with the host key recorded at
  pairing, and the receiver checks the signature and confirms the incoming link. Confirmation belongs to the exact
  incoming link: a [signed owner decision](machines-and-environments.md#confirmed-devices) applies to that pairing,
  and the link proves possession of its signing key. Desktop and browser confirmations apply to matching device
  proof keys. The Hub rechecks sends under the thread write lock. A linked wait checks its grant immediately before
  releasing the result. It needs no cross-workspace grant or grant authority. Unassigned scratch and private setup
  threads stay hidden.

**Asking a person.** `grant` records a request (`banneret_person_requests`) and changes nothing; the command prints
"Waiting for confirmation in the app". Settings → Environments → Cross-workspace access shows it as **Waiting for
you** with **Confirm** and **Decline**. It is `pending` and ends `confirmed`, `declined`, `withdrawn` or `expired`
(24 hours after it was made), and then never changes, unless it is marked confirmed without a receipt (below). Confirming needs the device's signature, and applies the grant
in the same database transaction that marks the request confirmed, so two confirmations at once apply it once.
Asking again while one is open is the same request.

`revoke` removes access at once, with no signature, and records a request the person confirms or answers with
**Restore**, which takes a new signature. A revoke of a grant that was never signed creates no request. The Hub
reports success only after the grant authority has recorded the revocation, using the authority identity in the
saved grant proof. If the authority is unavailable, or the socket belongs to another one, the Hub keeps the proof
with the pending revocation and retries before it accepts another proof for that target. The authority refuses
older grants even after the Hub database is rolled back. Restore is offered only when the authority records that the
revoke removed an active grant.

A revoke is final. Every one reaches the authority, also when the Hub holds no grant for the target and when it
removes the grants of an ended link, so nothing signed before it applies after it: not a grant or restore still on
its way, and not a proof written back into the database. A restore the authority recorded but the Hub lost can be
signed again while no later revoke or grant has come. One removal tells nobody: an ended link's grant that holds no
signature, on a Hub with no grant authority set up, is deleted and leaves no pending revocation.

The authority keeps a receipt of every answer a device signed. Repeating an answer reports it confirmed only when
the authority holds that receipt for that request and target. A request the database marks confirmed with no receipt
goes back to waiting for the person, and while the authority cannot be asked it is not reported confirmed
[apps/server/src/banneret/grantAuthorityCompanion.ts; apps/server/src/banneret/personRequests.ts].

Only a person's session (`personSession.ts`) may decide, and a session that is not one sees how many requests wait,
not a grant, request, link, environment or thread name. A decision names the action, thread and link the person was
shown, and a request that is not exactly that is refused. Whether a request is still open is read at the moment of
the update, so a slow check cannot confirm it past its time. The request holds IDs. The view reads the thread title
and host from the server or its confirmed Full-access link, and retains the last known names. A grant or request
with no title shows its host and thread ID. A linked grant needs a verified title and a live link before it can be
confirmed, and a local one a live local thread. A confirmation that cannot be checked is held back and the request
stays pending.

Once a link is revoked or expires, the app stops listing its grants and pending requests. A person reading the list
there revokes its grants and deletes them, with their signatures, pending requests and withdrawal receipt files,
once the link is revoked.
**Agent decision.** An expired link's are deleted only a week after the expiry, so a host clock that jumps less than
a week past it and is then set back loses no grant. `revoke --link` follows the same rule for a link that is no
longer live, and refuses an id that no incoming link session has. A grant or request is listed, in the app and by
`thread cross-workspace list`, only while workspace policy turns grants on for its thread or link. When the app
lists nothing and policy does not turn them on for the machine, Settings shows no Cross-workspace access section;
grants on live links are kept [apps/server/src/banneret/crossWorkspacePeers.ts].
**Limit.** A call is checked against policy for the thread it reaches, but a grant names only the calling thread and
link. A policy on for the reached thread alone enforces grants that neither list shows.

Thread search through MCP uses the same check: a caller finds only the threads it could read, by title or by
message. Hidden threads cannot use up the message results: when the first search's message hits are cut off, it
looks further, within the server's own message-search limits.

What an outside client finds without naming it follows the same rule [apps/server/src/banneret/scopedTasksAndWorkflows.ts;
apps/server/src/banneret/scopedRelatedThreads.ts]:

- A workflow run shows only when the caller may discover every thread it and its child runs name. A run with more
  than 100 runs below it, or whose child runs cannot be read, does not show.
- A scheduled task bound to a thread shows with that thread. One bound to no thread shows to the link that created
  it, and to local callers in the workspace of the thread it was created from. **Agent decision.** A task with no
  recorded creating thread (made in the app, or by a client without a thread) goes by the workspace of its project,
  and a No project one counts as Default, as an unowned No project thread does.
- An item copied from a fork source the caller cannot discover names the reading thread as its source.
- An agent in a thread a peer link started acts for that link: it discovers and reaches what the link may, never
  its thread's workspace, and a local grant naming that thread does not widen it. **Agent decision.** A launch does
  not record the linked thread that asked for it, so no link grant applies to such an agent.

A local grant names a local thread. An agent with shell access can run the grant CLI, which can only ask for a
person's signature in the app, or revoke.

**Grants for linked threads.** A linked thread's grant names the link session on this machine that a person here
approved at pairing, and the thread calling through it (`T3-Sender-Thread` names the thread, within that link
only). `thread cross-workspace grant --link <session> <thread>` names that incoming session. `--from`
filters the incoming list or checks the claim on a named link. The environment a peer claims cannot
select a link or grant access. A new link session needs a new grant.

The peer transcript stream, history pages and items use the same incoming link and authenticated
sender check. Each handler checks the resolved thread ID during admission. A link can read a
thread it started without a sender credential. For any other thread, the server requires a Full access link
and a current grant for the authenticated sending thread. Missing access and missing threads both return
`404 thread_not_found`.
An open stream checks access before sending each transcript item and closes when a periodic check
finds access gone. A verified person's viewer sends a credential for
the first configured outgoing sender on that link. The Hub reads the sender from its protected
configuration and uses it only while the local thread is live. The browser sends the target ID
and never receives the sender credential.

The CLI lists grants and labels both link directions. Settings → Environments shows outgoing links
from the selected environment and the live incoming sessions paired there. A confirmed session can
read those incoming sessions. Grants attach to one incoming session and one calling thread. That
thread needs a separate credential bound to the incoming session. Without confirmation or a grant,
a link bearer reaches only work started through the link. A wait checks access again before returning output.
[docs/banneret/peer-thread-credentials.md] Settings
→ Access lists the grants, their revoke action, and requests waiting for a confirmed device.

The CLI that first creates a grant request saves its receipt under the Hub state directory's private `receipts/`
directory. The creator can withdraw it with `thread cross-workspace grant --cancel --receipt-file <path>`
or supply the receipt through redirected stdin. Duplicate
asks do not create a receipt file. Successful withdrawal removes the saved receipt. The person can withdraw
a pending grant request using its id and a verified device bearer session. Withdrawal changes no access. It
competes with confirmation at the same pending transition, so a request that has already been answered or
expired cannot be withdrawn.

For agent list, read, send, wait and interrupt outside the link's own threads, a refusal names the destination
and points to confirmation in **Settings → Sharing & access**, or asks to pair with Full access. For other actions, a Full access
link needs a grant for the incoming link and authenticated calling thread to cross this boundary. A grant that
cannot be read grants nothing. Cross-workspace grant checks log
`Granted cross-workspace access` or `Denied cross-workspace access` (link, caller environment and thread, target
thread and workspace, operation), including a below-Full link's by-ID denials. A peer below Full access reaches only
its own link's threads, and a grant does not widen that. A context transfer shows only when the caller reaches both
of its threads. A tool that changes a named thread the caller cannot reach (a workflow stop, a settle, a force stop
and the rest) ends with thread_not_found before it touches the thread. A grant for an individual linked thread
allows named access and leaves discovery scoped to the link's own work.

**Link environment label.** The linking side names its environment in the redirect URI it registers when it links;
the client id signs that URI, and the token exchange records it against the new session, or fails the pairing if it
cannot. It is a label for finding a link, never authority: two links can name the same environment, and only the
granted link's calls match. A live peer bearer issued without a registry entry restores its entry when it
authenticates, using its original session ID. It has no recorded environment or signing key. Active peer sessions
renew on authenticated use and keep their session ID, confirmation and grants. Revocation or inactivity past the
credential's expiry requires linking again and confirming the replacement.
Re-pairing ends the previous session on the serving machine before replacing the local credential. If the previous
session cannot be ended, the replacement fails.
[apps/server/src/banneret/peerLinkEnvironment.ts]
[apps/server/src/banneret/crossWorkspacePeers.ts]

[apps/server/src/banneret/agents/threadTools.ts:24-55] [apps/server/src/banneret/agents/threadHandlers.ts]

### Orchestrator surface

On desktop and web, the sidebar's **Orchestrator** row opens **Work** in the main orchestrator's right
panel. **Needs you** opens the standalone list for the current workspace. A designated thread's header
has an **Open Orchestrator surface** button, and **Orchestrator** is also available from **Open a surface**.
The current tab and folded sections are remembered on the device. Empty sections stay hidden.

- **Work** shows [Needs you](today-and-needs-you.md#needs-you), open items, the orchestrator’s agents and chats,
  project orchestrators and pull requests. Open a Needs you row to answer at its source. Recipe reports addressed
  to this orchestrator also appear here.
- **Agents and chats** lists the agents of the thread's **Subagents** tab, with that tab's status words: each
  agent with the agents under it indented below, including agents on a linked machine. It also lists the other
  chats the orchestrator started, side chats among them. An agent or chat that failed or was interrupted comes
  first, and an agent moves together with everything under it. _Agent decision, pending review:_ finished agents
  are folded behind **N finished**, except those with an unfinished agent under them.
  [apps/web/src/banneret/orchestratorSurface/workModel.ts]
- **Memory** shows notes by layer. The main orchestrator has the **To review** queue and can restore dropped
  proposals. A project orchestrator shows what it still holds for its project.
  [Where memory appears](memory.md#where-memory-appears-in-the-ui)
- **Setup** shows the mode, schedule, checks, quiet hours and usage. **Reactive** is the default. **Proactive**
  checks for changes without a model call and sends a note when something changes. The first check sets the
  baseline. Quiet hours, the hourly cap and **Pause new work** defer those notes. A verified person can also see
  Machines, Rules and skills, and Access in Default. Company Machines lists the person’s machines enrolled
  there. While something stops the company's relay giving them (it is unreachable, refuses, does not allow or no
  longer knows the machine, the machine's clock is off, or its answers or settings can't be read), it says the
  machines can't be listed and why, until the tab has been read again. Where the relay may still list them, they
  are shown. Default lists this machine and its links. Rules and skills follow the thread’s scope. In the main
  orchestrator, **Agent settings** holds Model, Tool access and, where offered, Who can wake it. The server
  accepts changes to these settings from a verified person. **Save changes** sends the changed values and
  preserves the chat name. The section shows the machine memory setting with a link to Settings and offers
  to designate an orchestrator for the project from which the person opened the surface, in the same workspace.
  [Usage guard](providers.md#usage-guard)
- In a workspace with chat enabled, Work also lists the person’s channels and direct messages. Open one to read
  and reply, including in a message thread. **Company chat** is also a separate entry in the surface menu.
  Channel settings are on the Chats page.

### Open items

An orchestrator keeps briefings for its person as open items ([PRD-ORCH-thread-header](../prd/PRD-ORCH-thread-header.md),
part E), through `banneret_open_item`. Items stay on the machine and are scoped to a workspace. Open them in
**Work** or in the **Needs you** strip of the orchestrator’s chat. A verified person can answer, approve, defer or
dismiss an item, and reopen a resolved item.

- **Needs you strip.** Pinned above the messages in a main or project orchestrator’s chat: the open items of the
  role the thread holds, and any the thread raised, newest change first. Items decided later stay. It starts open,
  remembers being folded for that thread on the device, scrolls inside its own height, and is absent when nothing
  waits. The thread header shows the count, which opens and closes it. It lists open items only; held calls,
  questions and the other [Needs you](today-and-needs-you.md#needs-you) rows are not in it.
  [apps/web/src/banneret/orchestratorSurface/NeedsYouStrip.tsx]
- **Card.** The strip and Work show the same card from one store, so an answer in either resolves the item in
  both. Closed, it is a row: the question, the newest line of the briefing, the thread that raised it and its age.
  Open, it has the briefing and lettered options, each with its detail cut to one line until picked. **Add note** sends the person’s
  own words as the answer, with an option only when they pick one; on an approval the note goes with it. There is
  no urgency mark and no “suggested by”: an item carries neither.

- **Who.** Only the main orchestrator or a project orchestrator of the thread's own workspace creates, updates,
  closes, reads or lists. A linked or guest thread is refused, and so is a thread without the role. Read-only access is
  refused as for the other write tools, and so is a turn that answers another agent's question. The call runs without
  an approval card.
- **Bound to the role.** An item belongs to its workspace and to the role that raised it, the main or one project's
  orchestrator, not to a thread. A thread that moved to another workspace or lost the role reads and changes nothing
  of it. The main sees the whole workspace but changes only the main's items; a project orchestrator sees and changes
  only its project's. The person's choice goes to the thread that holds the role now, and the item stays open when
  none does.
- **Briefing.** Entries only ever add: what happened, findings, options (at most one recommended; a later `options`
  replaces the current set), actions taken, links. Option ids are stable: a label already offered keeps its id and a
  number is never reused. An update bumps the item's revision, so it shows as Updated until the person opens it or acts.
  Past 60 entries the middle folds into one summary entry; the first entry, the one holding the current options and
  the latest 30 stay.
- **Lists.** A list returns a page of summaries, newest change first, each with one line (at most 200 characters)
  from the newest entry that says what happened or what was found. The full briefing is read with
  `get` (tool) or the `open` action (person, which also clears the marker). A closed item is removed with its briefing
  30 days after it closed.
- **Person's side.** `server.banneretOpenItems` and `server.banneretOpenItemAct` need a person's session, judged by
  the one check in [safety](safety.md) (a root session, or a paired device the person confirmed), never from the
  device type a client claims. A CLI, MCP or peer session never answers. Actions: open, answer, approve, decide later, dismiss,
  reopen, seen. Every decision names the revision the person saw and is refused as stale when the item changed.
  Answer, approve and dismiss reach the role's thread as a user message under the command id
  `open-item-<id>-<round>-<thread>`, then save, so a crash leaves the item open and the retry de-duplicates.

| State                         | Person acts                            | Orchestrator acts                          |
| ----------------------------- | -------------------------------------- | ------------------------------------------ |
| open                          | answer, approve, dismiss, decide later | update, close (becomes dismissed)          |
| decided later                 | answer, approve, dismiss               | update (back to open), close               |
| answered, approved, dismissed | reopen                                 | nothing; close of a dismissed item repeats |

Agent decisions: `close` is the orchestrator withdrawing its own item and records `by: orchestrator`; it never
produces answered or approved and does not message the thread. Decide later sends no message. An update to a closed
item is refused until the person reopens it. Approve without a chosen option takes the recommended one.

### Header controls

The thread title opens the thread menu in ordinary and orchestrator threads, including side chats, subagents
and workflow transcripts opened in a pane. **Memory** is offered in designated orchestrator threads with
access to the notes. **Tool access** opens a dialog with one level per tool source for that thread.
**Wake settings** opens the thread's wake dialog when the relay offers agent handles. A relay with only a
shared wake preference opens Chat settings at that preference. The item appears only in company workspaces
whose relay supports waking agents from chat. If an explanation is needed in Default, use "Wake settings
control who can wake your agent from company chat."

**Pause new work** holds new automatic work on the thread's machine. It uses the machine switch in Default
and the selected relay in a company workspace. **Stop all** also interrupts the machine's running turns after
confirmation. The dialog opens with a visible focus ring on **Cancel**. From Default, the title-menu
confirmation offers Default and the machine's joined company
workspaces when there are company choices. This choice applies only to the confirmed stop. When the machine
banner already offers Stop all for the active scope, use that action.

The main title shows **Your agents are paused** while automatic work in the active scope is paused. The chip
opens a popover with **Resume** for that scope and takes the place of Resume on the matching machine banner.
Escape closes the popover and returns focus to the chip. Clicking outside also closes it. **Memory** appears while its panel is open and
closes it. **Tool access** appears when a source is below Read and write and opens its dialog.
[apps/web/src/banneret/chat/ThreadHeader.tsx] [apps/web/src/banneret/Pause.tsx]
See [safety](safety.md), [chat](chat.md) and [memory](memory.md).

### Subagents

Subagents are T3's own child threads (`delegate_task`) or provider-native subagents [docs/user/subagents.md:5-12].
They are never designated. A designation names one thread id, so a parent's children get no orchestrator role.
Stopping a parent stops its delegated subagents [docs/user/subagents.md:18].

On web and desktop, T3 opens the **Subagents** tab by itself when a thread delegates. On a main or project
orchestrator thread it does not; the tab still opens by hand
[apps/web/src/banneret/orchestratorSurface/subagentsAutoOpen.ts].

### Default model for a new orchestrator thread

`create` and a "new thread" hand-off launch a thread with [apps/server/src/banneret/Orchestrator.ts:91-121]:

| Field               | Value                                                                    |
| ------------------- | ------------------------------------------------------------------------ |
| model               | the model the card chose, else resolved for the target project, as below |
| runtime mode        | `settings.defaultRuntimeMode`                                            |
| interaction mode    | `default`                                                                |
| workspace strategy  | `root` (no worktree)                                                     |
| created by / source | `user` / `web`                                                           |

One function picks the model, for the project the thread is launched in
[apps/web/src/banneret/newThreadModel.ts]. The web's new-thread screens call it and the server bundles it from
the web app, so nothing there may need a browser. In order:

1. The saved default: the project's own, else the machine's. A project default whose provider is off in that
   project, or whose model is hidden, does not count [packages/shared/src/projectSettings.ts:139-165].
2. Else the automatic pick that Settings shows as "selected automatically": the first provider group, its first
   selectable instance and that instance's default model [apps/web/src/providerInstances.ts:282-296]. If the person hid
   that model, the first visible default, else the first visible model in their order.
3. If that model's usage window is used up and the saved fallback can run, the fallback
   [packages/shared/src/usageLimits.ts:67-104].

A saved default counts only while its provider can run. One whose provider is off, gone, signed out, not
installed or in an error state gives way to the automatic pick. One whose provider has not been checked yet is
kept [apps/web/src/banneret/newThreadModel.ts] [apps/web/src/banneret/newThreadModel.test.ts]. Settings still
shows such a saved default, with a note on the Model row
[apps/web/src/components/settings/ProjectDefaultsSettings.logic.ts:19-57].

If steps 1 and 2 find no model on a provider that can run, the launch fails with `no_model`.

The composer's new thread and a draft moved to another project or machine take their model from it
[apps/web/src/hooks/useHandleNewThread.ts] [apps/web/src/lib/seedDraftModelSelection.ts]. An open draft's
screen uses it only to apply the usage fallback [apps/web/src/components/ChatView.tsx]: a model that changed
when the provider list arrived would cancel a send waiting for it. There a person's own choices come first: with no saved default, the model
carried from the open thread or the last one they picked stays. A web test checks that this function's automatic
pick equals the one Settings shows [apps/web/src/banneret/newThreadModel.test.ts].

"Review my workflow" launches no thread. It runs in the main orchestrator thread with that thread's current
model [apps/server/src/banneret/memory/workflowModel.ts:82-115].

### Company personas

Everything here is shown only while the company relay advertises `personas` version 1 in its signed capabilities.
Without it there is no **Personas** row in the sidebar, the screen says personas are off, and the Hub makes no
persona call [apps/server/src/banneret/relay/Personas.ts] [apps/web/src/banneret/personas/personas.logic.ts].

- **Personas** in the company sidebar opens the catalog: each persona with who holds its duty. A persona with no
  approved version says so and cannot be assumed.
- A persona's page shows its duty status and, under the header, **Overview**, **Queue** (only while this machine
  holds the duty) and **Reports** (only with `persona.reports`).
- The header's one action is **Assume duty** when nobody holds it, **Load approved bundle** when this machine
  holds it on an out-of-date version, and otherwise **Start personal chat**. The ⋯ menu holds **Release duty**
  while this machine holds it, and **Start personal chat** when it is not the header action.
- Assume asks for the model. It offers the persona's allowed models when the person may read its settings, and
  this machine's providers otherwise; the relay refuses a model outside the list.
- The hand-off note (Goal, Done, Next) is shown and editable only while this machine holds the duty, and is shown
  again for review at release. The next holder starts from it.
- What a person may do comes from their `persona.*` permissions in the capabilities, read in one place. An
  unknown or missing permission allows nothing. The relay checks every call again.
- **Needs you** lists the requests and scoped grants waiting for a person with `persona.approve`: who asked, the
  persona, what it covers (a repository, or a pull request and its head commit), the conditions and when a grant
  expires. **Approve** sends a fixed reason, because the relay requires one; **Decline** asks for the reason. The
  first decision wins, and a later one is told so. The relay's own Needs item for the same request is not shown
  twice. An opened approval shows the whole request. A holder also sees the
  [duty reports](#the-duty-loop) waiting for them there.
- Below 440 px wide, the catalog puts each persona's duty status under its name, and a persona's page drops its
  avatar and narrows the gap between its tabs.

The Hub server holds the duty session for its machine, per persona:

| State   | Event                                                | Next                          |
| ------- | ---------------------------------------------------- | ----------------------------- |
| none    | assume: a duty session starts and assumes            | holding                       |
| none    | assume refused (held, model, permission)             | none; the unused session ends |
| holding | heartbeat answered                                   | holding                       |
| holding | heartbeat refused as out of date                     | holding; shown as stale       |
| holding | load approved bundle: read it, heartbeat on its hash | holding on the approved hash  |
| holding | release, or the relay names another holder or none   | none                          |
| holding | heartbeat reporting the usage window used up         | none; shown as released       |
| holding | heartbeat refused for any other reason               | none                          |
| any     | leave, another machine id, or personas withdrawn     | none                          |

Heartbeats go out three times per hold timeout, on a timer only. Each reports the holder's provider usage on the
duty's model and nothing about what the person does: whether the usage window is used up, and, where the person
and the company policy share usage, its used percentage, which the relay shows only if the company turns that on. The reading is the fullest window that applies
to the model, on whichever account here that runs it has the most left; usage that cannot be read is never reported
as used up [apps/server/src/banneret/personas/dutyUsage.ts]. Usage is otherwise refreshed only while an app is
open, so when a reading is five minutes old a heartbeat asks the provider again and a later one reports the answer.
A used-up report releases the duty, and the persona's page on that machine says **Usage exhausted · Duty released**
until the Hub restarts; other machines show no one on duty. Sessions live in memory: after a restart the relay lets the duty time out, and the person's other
machine shows as "You, on another machine" without controls.

Only a verified person changes anything: an agent or an unverified session can read the catalog, queue, reports,
approvals and the template list, and every other persona action is refused, including reading a persona's settings
or its held reports
[apps/server/src/banneret/personas/PersonaChats.ts].

**Company settings** need `persona.manage`. **Open company settings** in a persona's ⋯ menu shows:

- **Bundle**: the newest version's instructions, skills, tools and settings, which version is approved, and
  **Approve version N** while a newer one waits. **Edit bundle** changes the instructions, the skills, the tools
  (each with a name, whether it works on a repository, and an optional permission the person running the persona
  must hold) and the settings, typed as one JSON object. Saving makes a new version that waits for approval. An edit
  that started from an older version than the newest is refused, and so is putting back the exact content of an
  earlier version, which the relay would not store again. Under **Earlier versions**, **View** shows a version's
  instructions, skills, tools and settings, read only. **Restore this version**, there or in the list, copies it
  into a new version that waits for approval; every earlier version stays. Because the relay stores nothing new for
  content it already has, the copy's settings also record `restoredFromVersion` and `restoredOverVersion`.
- **Access and request rules**: the persona's name (**Edit name**), its allowed models (**Edit models**, one
  `provider/model` per line, lowest tier first; none listed allows any) and the minimum model tier (a model's place
  in that list), the repositories it may work in (**Edit scope**), one rule per request type and role (**Edit
  rules**: Human approval, Persona judges or Accept automatically; **Remove** takes a rule away, so those requests
  need approval again), what the persona may delegate (**Edit permissions**: each permission it may grant to a
  requester's agent, with the conditions that must all hold, chosen from checks pass, the review is clear, the branch
  is up to date and the requester has a role), buffering requests while on duty, and showing the holder's usage
  percentage. Each save changes only what was edited and applies at once, including delegated permissions, which also
  bind grants already given. A model list shorter than the minimum tier is refused.
- **Memory proposals**: **Add to shared memory** or **Keep private**. The same notes wait in
  [Needs you](#proposed-memory).
- **Activity**: the persona's last 50 audit entries, with who asked and who ran each.

**Manage personas** in the catalog (**Browse templates** while there are none) lists the built-in templates:
Release guide, Code reviewer, Knowledge steward, Operations reviewer and Dispatch guide. **Use template** adds a
persona under an unused id with empty rules and no repositories, and its first version waits for approval, so
nobody can use it before a manager has read it. The Code reviewer template's settings block only on blocking
findings and hand over to a human approver after 2 review rounds
[apps/server/src/banneret/personas/templates.ts].

### The duty loop

**Off unless the machine's owner starts the Hub with `BANNERET_PERSONA_DUTY_LOOP=1`.** There is no switch in the app
yet. With it on, once a minute the Hub looks at each persona this machine holds, and gives one thing at a time to a
new agent run [apps/server/src/banneret/personas/dutyLoop.ts]. It has two sources:

- **The queue.** Requests, and channel mentions, which the relay adds to the same queue.
- **A scheduled check,** when the approved bundle's settings have `dutyWatchMinutes` (never under 15). A run looks at
  what the persona's instructions say to watch. Nothing else wakes the loop.

| State    | Event                                                                         | Next                                                      |
| -------- | ----------------------------------------------------------------------------- | --------------------------------------------------------- |
| idle     | a scheduled check is due, and no earlier finding waits for the holder         | checking: a run looks                                     |
| idle     | the queue holds a request the persona must judge                              | judging: a run decides                                    |
| idle     | the queue holds an accepted request that has no report yet                    | working: a run does it                                    |
| idle     | the same, or a check is due, on a machine the persona's settings do not allow | idle; the request waits, and the hand-off note says so    |
| checking | the run is over, with nothing to report or no answer                          | idle; the next check is one interval later                |
| checking | the run is over, with a finding                                               | idle; the finding is held for the holder like a report    |
| judging  | the run is over, with accept or refuse                                        | idle; the relay records the decision                      |
| working  | the run is over, with a report                                                | idle; the report is held for the holder                   |
| working  | the same, with auto-post on                                                   | idle; the report is posted and the request done           |
| held     | the holder chooses **Post report**                                            | posted; a request it answers is done                      |
| held     | the holder chooses **Discard**                                                | dropped; this duty does not do the request again          |
| held     | **Post report**, on a request that no longer waits for one                    | dropped; nothing is sent                                  |
| held     | the relay cannot be reached when posting                                      | held                                                      |
| held     | the same person takes the duty again after a restart                          | held                                                      |
| any run  | the run is not over, or waits for the holder                                  | the same                                                  |
| any run  | the relay cannot be reached with the answer                                   | the same; sent again a minute later                       |
| any run  | the run cannot start, ends without an answer, or the relay refuses            | idle; a request is left for the holder                    |
| any      | the duty ends while the Hub runs                                              | idle; the run is stopped and held reports are dropped     |
| any      | the Hub restarts                                                              | idle; held reports are kept, skipped requests tried again |

Each run is its own thread, titled after the persona and the request (or **Scheduled check**), with the same bundle, privacy, isolation and
audit as a [personal chat](#personal-persona-sessions), but admitted on the duty session and its model. It runs
supervised, so risky steps wait for the holder's approval. The prompt carries the hand-off note and the request as
data. Reading the queue and posting go through the Hub, which takes the answer from the run's last message: a
short JSON verdict when it judges, the report itself when it works or finds something. A check that replies
`NOTHING TO REPORT` is dropped. **Share to persona reports** is not offered in a run.

- **A run is over when its thread is.** A turn can end while the run still has a subagent, a background task, work
  it waits on, a question or a queued message; its last message is not the answer then. The Hub takes the last
  message of the latest turn, once two looks in a row find the same turn ended. A command the run leaves running
  does not hold it.
- **A run ends with its duty.** Releasing it, another holder taking it, losing it or leaving the company stops the
  run's thread and its agent process at once. The Hub sends a run's verdict or report only on the duty session that
  started it, so a later duty cannot send it either, and that thread takes no further turns. The one exception is a
  report held across a restart, which the same person can post by hand.
- **The holder releases each report.** A finished report waits in the holder's **Needs you**, under Persona
  approvals, with the whole text and **Post report** and **Discard**. It goes when the duty ends.
- **A restart keeps held reports.** They are saved on this machine, in a file only this user can read
  [apps/server/src/banneret/personas/savedReports.ts]. When the same person takes the duty again, which the relay
  allows once the old hold times out, they are back, and none is posted until they choose **Post report**.
- **A report is posted once.** Before posting, the Hub asks the relay whether the request still waits for a report,
  so a post whose answer was lost is not sent again [apps/server/src/banneret/relay/Personas.ts].
- **The loop keeps the hand-off note** [apps/server/src/banneret/personas/handOff.ts]. It adds one line for each
  request it touched: the kind of request, who asked and where it stands, never the request's words or anything a run
  wrote. The lines go out with every heartbeat, so a duty that lapses, or is let go for provider usage, still hands
  over. A note a person saves is kept as they wrote it, and a release with an empty note keeps the loop's lines. When
  a list is full, the loop's oldest lines go first.
- **The settings can say where the work runs.** With `dutyRunsOn` set to `shared`, the loop does work and checks only
  on a Hub on a [shared machine](pool-and-shared-machines.md) (a seat); with `sandbox`, only on the Hub of a sandbox
  booked with inside control, whose image has to turn the loop on. Elsewhere it still judges, and accepted requests
  wait for a holder there. Any other value matches no machine. The Hub books and reaches no other machine for a
  persona: the holder takes the duty from the Hub the work should run on. This is a rule the Hub follows, read from
  its own environment; the relay does not check where a duty is held.
- **Auto-post** is off. The holder turns it on with **Auto-post reports** in the Duty card of the persona's page,
  shown only on the machine that holds the duty and only while that machine runs the duty loop
  [apps/web/src/banneret/personas/PersonasPage.tsx]. Later reports are then posted at once; reports already waiting
  still wait. It is off again at the next duty.
- **Verdicts** are sent without waiting, because the request cannot move without one. The reason sent is a fixed
  sentence unless auto-post is on, so no text a run wrote leaves the machine before the holder releases it.

### Personal persona sessions

A person with `persona.use` starts a personal chat from the persona's page and picks the model. It is an ordinary
thread named after the persona, on the person's own provider usage, in a No project folder of its own. Its id
starts with `persona-chat-`, a namespace only the server creates
[apps/server/src/banneret/personas/PersonaChats.ts].

| State | Event                                                      | Next                                                        |
| ----- | ---------------------------------------------------------- | ----------------------------------------------------------- |
| none  | start: the relay admits the person on the model            | open; the thread exists and holds the approved bundle       |
| none  | start refused (permission, model, no version, no provider) | none; nothing is created                                    |
| open  | a turn starts: the relay admits it on the turn's model     | open; the bundle files are written again, the turn runs     |
| open  | a turn is refused, or the relay cannot be asked            | open; the turn does not start and the chat says why         |
| open  | a new version is approved                                  | open; the next turn starts a relay session on that version  |
| open  | **Share to persona reports** under a reply, then confirmed | open; the relay holds that reply as a report, marked shared |
| open  | **Propose a memory note**, written and confirmed           | open; the note waits for a persona manager                  |
| open  | the Hub restarts                                           | open; the next turn starts a new relay session              |

- **Bundle.** The Hub accepts a bundle only if the SHA-256 of its canonical JSON is the approved hash. It writes
  `AGENTS.md` and `CLAUDE.md` (instructions, tool list, settings, shared memory and the person's own notes) and one
  `SKILL.md` per skill into the chat's folder, and the turn carries one line pointing the agent at them. Before
  each turn it also deletes any provider settings, rules or server files the chat wrote into that folder. A turn
  from any other folder is refused [apps/server/src/banneret/personas/bundleFiles.ts].
- **Private.** Only the verified person sees the chat, in their thread list, search and archive. It is left out of
  other sessions' thread lists and search, agents' thread tools and linked machines. A thread it delegates to is as
  private: reading it by its id takes the verified person, and no guest or linked machine can read it. Neither can
  be forked, moved, handed off or shared [apps/server/src/banneret/chat/recipeSetupPrivacy.ts]
  [apps/server/src/banneret/chat/recipeSetupSearch.ts] [apps/server/src/banneret/chat/recipeSetupWs.ts].
- **Isolated.** The Hub's memory is neither read nor written in the chat or in the threads it delegates to. The
  agent gets only the [tools a persona may use](#tools-a-persona-may-use), and none of the MCP servers in the
  person's settings. What else is held back depends on the provider:
  [what a persona is held to](#what-a-persona-is-held-to).
- **Audit.** Each finished tool call is recorded on the relay by its name only, never its input or output. That
  covers the chat and every subagent thread under it, however deep, and starting a subagent is recorded too. The
  Hub saves each call before sending it, so an outage or a restart does not lose it
  [apps/server/src/banneret/relay/PersonaToolCalls.ts]:

  | The call is | Event                                                    | Then                                  |
  | ----------- | -------------------------------------------------------- | ------------------------------------- |
  | none        | a tool call finishes                                     | saved, under the chat's relay session |
  | saved       | the relay records it                                     | gone                                  |
  | saved       | the relay cannot be reached, or its answer is lost       | saved; sent again every minute        |
  | saved       | the Hub restarts                                         | saved; sent once the relay answers    |
  | saved       | sent a second time                                       | the relay keeps one entry for it      |
  | saved       | the relay refuses it, such as after a permission is lost | dropped, with a line in the Hub's log |
  | saved       | 1,000 newer calls are waiting                            | dropped, oldest first                 |

  The table is for a relay that says it takes tool calls late. To any other relay the Hub sends no call id or
  time: a call still waits and is sent again, but the relay takes it only while its session can act, and one whose
  answer was lost may be recorded twice.

- **Reports.** Nothing from the chat reaches the report feed except a reply the person shares. The server reads
  that reply's text from the thread; the client only names it.

### Proposed memory

**Propose a memory note**, beside the chat's privacy line, sends the text the person wrote to the relay as a
proposal. A duty run has no such link, and the server refuses one from it. The relay refuses a note that looks like
it holds a secret.

| State   | Event                                              | Next    | Who gets the note in a session                 |
| ------- | -------------------------------------------------- | ------- | ---------------------------------------------- |
| none    | a person proposes it from their personal chat      | waiting | only the proposer, in their own personal chats |
| waiting | a persona manager chooses **Add to shared memory** | shared  | everyone, in every session with the persona    |
| waiting | a persona manager chooses **Keep private**         | private | only the proposer, in their own personal chats |

Waiting notes show in **Needs you**, under Persona approvals, to a person with `persona.manage`, and on the
persona's company settings. Holding the duty does not by itself let a person decide.

### Tools a persona may use

A personal chat and a duty run get the same short list from the Hub's agent tools. The Hub's MCP server itself hides
and refuses everything else, including a call made through `tool_call`
[apps/server/src/banneret/personas/toolAccess.ts].

| Tool                                 | Personal chat | Duty run   | Pre-approved on Claude |
| ------------------------------------ | ------------- | ---------- | ---------------------- |
| `send_to_user`, `tool_search`        | yes           | yes        | yes                    |
| `tool_call`                          | yes           | yes        | no                     |
| a `banneret_*` tool the bundle names | yes           | reads only | reads only             |
| every other tool, resource or prompt | no            | no         | no                     |

A tool that is not pre-approved is asked for, because a persona chat is always supervised.

So a persona cannot start threads or subagents through the Hub, read or send to other threads, ask for a secret,
drive the browser or a device, change projects, schedules or MCP servers, or write to issues and pull requests
through the Hub. A persona thread is also started with no plugin or company-source server and none of the MCP
servers in the person's settings [apps/server/src/banneret/plugins/session.ts].

### What a persona is held to

Every persona turn runs in **Supervised**, whatever mode the chat shows. Beyond that, the Hub holds each provider to
what it has a switch for, and the persona's `AGENTS.md` lists both halves so it never claims a limit it does not
have [apps/server/src/banneret/personas/narrowing.ts].

| Provider           | Asks before it acts          | Person's permission rules and hooks          | MCP servers in config files           | Provider memory and own instructions       |
| ------------------ | ---------------------------- | -------------------------------------------- | ------------------------------------- | ------------------------------------------ |
| Claude             | yes                          | not loaded                                   | off                                   | off                                        |
| Codex              | for changes, not for reading | saved command rules apply                    | off                                   | asked off, unchecked; own `AGENTS.md` read |
| Cursor, Grok Build | it only reads                | settings files not loaded; account unchecked | off (team and device management stay) | unchecked                                  |
| OpenCode           | yes                          | apply                                        | off, except on a server they run      | own instruction files read                 |
| Antigravity        | unchecked                    | apply                                        | off                                   | own instruction files read                 |
| any other          | unchecked                    | apply                                        | may be on                             | apply                                      |

- **Claude** loads only the settings in the chat's folder. The sign-in entries of the person's settings file are
  carried over (the helper commands, and the `env` names for the model's address and credentials). `CLAUDE.md` files
  above the folder are excluded, auto memory is off, and the tools that reach other sessions or schedule work are
  removed. A company's managed Claude settings still apply.
- **Codex** gets memory, hooks, plugins and apps switched off in the thread's config. Codex does not say whether one
  app-server honours that per thread.
- **Cursor and Grok Build** run on one SDK, which reads `mcp.json` only with its project or user settings source. A
  persona gets neither, and is sent the instruction file from its own folder only. The SDK cannot ask the person
  before it acts, so a persona there gets the reading tools and no command or file change.
- A subagent or fork of a persona chat is held the same way. Its id does not say so; its thread's root does
  [apps/server/src/banneret/plugins/session.ts].

## Interactions

### Take and hand-off routing

1. The person chooses **Send to my orchestrator**, **Start working here** or **Just claim it** on the selected
   machine. See [Take options](tasks-and-leases.md#take-routing-which-machine-and-where-the-work-goes).
2. The lease service claims the task. When the claim succeeds, the send option uses the task URL, title, last
   release note and claim id. Start opens a new chat. Just claim stops at the claim.
3. The built-in task source calls `sendTask` for the orchestrator option. A plugin-owned task only claims.
4. `sendTask` picks the destination [Orchestrator.ts:207-219]:
   - a project orchestrator whose project's remote matches the task repository;
   - else the main orchestrator;
   - else nothing: no thread is made. The task stays claimed, and the result is "Taken. No orchestrator to send it to."
     with `handoffFailure: "no_orchestrator"`. The web shows it as a notice with a **Set up orchestrator** action that
     opens the card.
5. For an accepted hand-off with "Where it continues: A new thread", it launches a new thread in the destination's
   project [Orchestrator.ts:224-232] [LeaseControls.tsx:392-401] [apps/server/src/banneret/chat/Handoffs.ts:117].
6. It queues one message: the task as JSON (relay origin, task id, issue, URL, title, repository, last release
   note), a sandbox line when a new sandbox was chosen, and "Use the `banneret_start_task` prompt" (project) or
   "`banneret_route_task`" (main) [Orchestrator.ts:233-258]. Command and message ids derive from a hash of relay,
   task URL and claim, so a retry does not send twice [Orchestrator.ts:223, 251-252].
7. The result detail reads "Taken. Sent to `<thread title>`.", "Taken. No orchestrator to send it to." or "Taken. Could
   not send to your orchestrator. `<reason>`" [LeaseService.ts:995-1000].

A hand-off that the receiver's own rule covers is checked before it is accepted. With orchestrators on and none to
send it to, nothing is accepted or claimed: the offer waits for a click, its card says "No orchestrator is set up, so
this hand-off waits for you to accept it.", and the receiver's Needs you item for it says the same. **Start working
here** and **Just claim it** still work on the click. Once there is an orchestrator, the next check accepts the offer.

A hand-off already accepted for **Send to my orchestrator**, by rule or by click, whose orchestrator is gone before the
take, waits too, with nothing claimed. Its card says why, and Needs you has an item for it from the next check, without
waiting for the relay to call it stalled; that item takes the place of the relay's stalled one. **Take now** answers
"Nothing was taken. No orchestrator is set up." with the **Set up orchestrator** action.

Each of the receiver's machines works this out for itself, every few seconds, and keeps it in memory. The machine chosen
to take the task knows from its own check. Any other goes by the relay's
[designations](../../banneret/relay-v1/README.md#orchestrator-designations): the chosen machine holds neither the main
role nor the one for the task's repository. The choice made by a click never leaves the chosen machine, so only a rule's
acceptance is sure to send [apps/server/src/banneret/chat/Handoffs.ts]:

| Where it is read          | How it was accepted | The card says                                                                                                                                          |
| ------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The machine taking it     | rule or click       | "No orchestrator is set up, so this hand-off waits. Your Hub takes the task once you set one up."                                                      |
| Another of their machines | rule                | "No orchestrator is set up on the machine chosen to take this task, so this hand-off waits. Set one up there."                                         |
| Another of their machines | click               | "The machine chosen to take this task has no orchestrator. If you sent the task to your orchestrator, this hand-off waits until you set one up there." |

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

Besides "Moving a thread", what ships:

| Mechanism                                         | What moves                                                                                                                                        | Limits                                                                                                                                    | Source                                                                                                           |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Move to project (`thread.workspace.move`)         | A thread moves to a project's root, to No project or to a folder, from T3's own menu; Move to… uses it for a project's root in the same workspace | No task lease on the thread, and it stays in its workspace                                                                                | [apps/server/src/project/ThreadWorkspaceService.ts] [apps/server/src/banneret/scratchPromotionGuard.ts]          |
| Turn into project (`thread.project.adopt-folder`) | A scratch thread becomes a thread of a new project at the same folder; a Move to… done in steps ends with the same command                        | No unfinished work; the target project's root must equal the thread's current folder, or `folder` names the thread's folder in the target | [apps/server/src/orchestration-v2/Orchestrator.ts:5985-6040] [docs/user/thread-sidebar.md:17]                    |
| `t3_thread_transfer` `fork`                       | Copies context into a new thread with the same setup, same project                                                                                | No project change                                                                                                                         | [apps/server/src/mcp/toolkits/thread/tools.ts:169-194] [apps/server/src/mcp/toolkits/thread/handlers.ts:204-213] |
| `t3_thread_transfer` `merge_back`                 | Merges context into a related thread in the same project                                                                                          | Same project only                                                                                                                         | [mcp/toolkits/thread/tools.ts:172]                                                                               |
| `t3_worktree_handoff`                             | Moves this thread into a new worktree and branch                                                                                                  | Same project; ends the live session                                                                                                       | [apps/server/src/mcp/toolkits/worktree/tools.ts:28-40]                                                           |
| Portable hand-off                                 | Budgeted history to a new provider session (provider switch, fork)                                                                                | History cap `T3CODE_CONTEXT_HANDOFF_TOKEN_CAP`, default 16000                                                                             | [docs/user/portable-handoffs.md:3-20]                                                                            |
| `banneret_move_task` prompt                       | A task's work (branch, Goal/Done/Next) to another machine, not the thread                                                                         | Company tasks only                                                                                                                        | [docs/banneret/agents.md:347] [agents/startTask.ts:12, 23]                                                       |
| `delegate_task` to a linked machine               | Starts a new thread there, in its own worktree with `isolation: "worktree"`                                                                       | New thread, not a move                                                                                                                    | [docs/user/subagents.md:9, 21]                                                                                   |

"Threads from older T3 Code versions" is a one-time database migration, not a move [docs/user/thread-migration.md:1-8].

## Mechanism and shipped defaults

| Setting or rule                         | Kind           | Shipped value                                                                                                        | Where it is set            | Source                                                                                                             |
| --------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Roles                                   | mechanism      | main (one per company workspace), project (one per project)                                                          | code                       | [OrchestratorState.ts:11]                                                                                          |
| Scope of a designation                  | mechanism      | this machine only                                                                                                    | file on the machine        | [OrchestratorState.ts:12-16]                                                                                       |
| Workspaces that can have orchestrators  | mechanism      | Default, and company (Enterprise) workspaces with a joined relay                                                     | code                       | [OrchestratorScope.ts:21-50]                                                                                       |
| Clear role on settle, archive, delete   | mechanism      | on                                                                                                                   | code                       | [Orchestrator.ts:67-83]                                                                                            |
| Replacing a designated thread           | mechanism      | asks Settle, Keep both or Cancel; never settles without an answer                                                    | code                       | [Orchestrator.ts:186-200]                                                                                          |
| A move lands in                         | mechanism      | the target project's root or a new worktree of it, or for No project the folder the thread already works in          | code                       | [ThreadMove.ts] [moveWorktree.ts]                                                                                  |
| T3 automatic settlement of idle threads | default (T3)   | after 7 days, except designated orchestrators, which it never settles                                                | Settings → Threads         | [packages/contracts/src/settings.ts:99] [apps/server/src/orchestration-v2/ThreadSettlementService.ts:361, 384-389] |
| Take sends the task to an orchestrator  | default        | on ("Just claim it" unchecked)                                                                                       | Take dialog                | [LeaseControls.tsx:336]                                                                                            |
| Where an accepted hand-off continues    | default        | the project orchestrator                                                                                             | hand-off dialog            | [LeaseControls.tsx:335, 399]                                                                                       |
| Delivery of the task message            | mechanism      | queued behind the running turn                                                                                       | code                       | [Orchestrator.ts:255]                                                                                              |
| New orchestrator thread title           | default        | `<company> orchestrator`, `Default orchestrator` in Default                                                          | code                       | [Orchestrator.ts:173]                                                                                              |
| Setup card values                       | default        | the default model, who can wake it: only me, Banneret tools: read and write, memory: as the machine has it           | the card                   | [apps/web/src/banneret/OrchestratorSetup.tsx]                                                                      |
| Model for a new orchestrator thread     | default        | saved default for the project or machine, else the automatic pick; then the saved fallback on a used-up usage window | Settings → Threads → Model | [apps/web/src/banneret/newThreadModel.ts]                                                                          |
| Sidebar row for outside collaborators   | policy in code | hidden                                                                                                               | code                       | [EnterpriseSidebarRows.tsx:107], gap                                                                               |

## Known gaps

- Another machine knows only the orchestrators the relay lists: one it does not list (a second main, or a project no
  workspace claims) reads as none there. After a click that chose **Start working here** or **Just claim it**, it also
  shows the conditional line until the chosen machine takes the task →
  [PRD-ORCH-thread-header](../prd/PRD-ORCH-thread-header.md) R50.
- Default designation is per machine: a person with three machines can have three Default mains, and a Default
  role cannot follow a move → [PRD-ORCH-move-thread-to](../prd/PRD-ORCH-move-thread-to.md) R3. Two company mains
  that nobody took over from each other, set before the relay held them, are both left alone.
- A move into a project that tracks repositories of its own lands in the project's checkout, not in a task
  folder → no PRD.
- A move that stopped after making its worktree, then finished by a second try, does not run the setup script.
  While a moved thread's setup script runs, its card sits under the thread's first message, not at the end
  → no PRD.
- The Main orchestrator row is hidden by admission, not by a named permission → no PRD.
- The duty loop has no switch in the app, does not act as the persona's bot identity (comments and channel posts),
  and does not start runs on shared machines or sandboxes
  → [PRD-ORCH-personas](../prd/PRD-ORCH-personas.md) R6, R12, R25.
- A duty run that ends its turn while a command or monitor it left in the background is still going makes what it
  had written the report, and a run still going when the Hub restarts is started again
  → [PRD-ORCH-personas](../prd/PRD-ORCH-personas.md) R12.
- Needs you shows a newly held report only when it is next opened or the company feed changes, and a held report is
  lost when its duty ends → [PRD-ORCH-personas](../prd/PRD-ORCH-personas.md) R12.
- **Auto-post reports** has no approved mockup → [PRD-ORCH-personas](../prd/PRD-ORCH-personas.md) R12.
- Only Claude holds a persona to all of [what it should be held to](#what-a-persona-is-held-to). The other
  providers have no switch for part of it, and only the persona's own instructions say so: no screen does
  → [PRD-ORCH-personas](../prd/PRD-ORCH-personas.md) R8.
- A proposed memory note raises no notification or Needs you badge, so a manager sees it when they open Needs
  you or the persona's settings; its proposer is not told the decision, and the agent cannot propose one itself
  → [PRD-ORCH-personas](../prd/PRD-ORCH-personas.md) R22.
- A tool's name and a permission are typed, with no list to pick from → [PRD-ORCH-personas](../prd/PRD-ORCH-personas.md)
  R1, R26.
- A change to delegated permissions needs no second approval, because the relay keeps them in the persona's
  settings, not in a bundle version → [PRD-ORCH-personas](../prd/PRD-ORCH-personas.md) R26, R27.
- A persona tool call is still missing from the audit log if the Hub stops before saving it, if the relay refuses
  it, or if more than 1,000 are waiting. With a relay that does not take late calls, one is also missing when its
  session ends first. **Activity** shows when the relay received a call; the time it ran is stored on the relay
  and not shown → [PRD-ORCH-personas](../prd/PRD-ORCH-personas.md) R13.
- Proactive checks read the company relay feed. Default has no check source yet.

## Decisions

- [ORCH-01 Personal main orchestrators](../decisions/ORCH-01-personal-main-orchestrator.md)
- [ORCH-03 An orchestrator follows its thread](../decisions/ORCH-01-personal-main-orchestrator.md#orch-03-an-orchestrator-follows-its-thread-to-another-machine-one-designation-per-person-not-per-machine)
- [ORCH-02 Company personas](../decisions/ORCH-02-company-personas.md)

Sources: fork `dc78f29f`, relay `1b83753c`.
