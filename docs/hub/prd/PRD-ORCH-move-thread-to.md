# PRD-ORCH-move-thread-to: move a thread, and designate, replace, retire and archive orchestrators

## Status

Pending approval. Partly built.

## Current behaviour

- No action moves a thread to another project or workspace. "Turn into project" only promotes a scratch folder in
  place, and the target root must equal the thread's folder
  [apps/server/src/orchestration-v2/Orchestrator.ts:6008-6030]. `t3_thread_transfer` forks or merges within the
  same project [apps/server/src/mcp/toolkits/thread/tools.ts:169-194]. Adding a scratch folder to a workspace takes
  every scratch thread in that folder with it.
- Designation is stored per machine, per company workspace, in `orchestrators.json`
  [apps/server/src/banneret/OrchestratorState.ts:12-16]. Personal has no orchestrators
  [apps/server/src/banneret/Orchestrator.ts:119-125]. A person with three machines can have three main
  orchestrators in one company.
- "Use as my main orchestrator for `<company>`" replaces the current main with no question; the old thread is left
  as it was [Orchestrator.ts:153-167] [apps/web/src/banneret/orchestratorStore.ts:136-140].
- There is no **Archive orchestrator** item; Archive is T3's thread action, which clears the role
  [Orchestrator.ts:71-77].
- T3 settles idle threads after 7 days by default, orchestrators included, unless the thread's own
  "Auto-settle behavior" is set to Never [packages/contracts/src/settings.ts:99]
  [apps/server/src/orchestration-v2/ThreadSettlementService.ts:185] [docs/user/thread-sidebar.md:54-55]. The
  settle event then clears the role [Orchestrator.ts:71-77].

## Requirements

### Move to…

- **R1.** The thread menu has **Move to…**. It lists the projects of every workspace on this machine, plus
  **No project**, grouped by workspace.
- **R2.** A move keeps the thread id, its history and its provider session record. The thread's folder becomes the
  target project's root, or a new worktree of the target project when the project's settings ask for one.
- **R3.** A move is refused while the thread has unfinished work, with "Finish or stop the current turn first."
- **R4.** When the thread has a worktree or uncommitted changes in its current folder, a raw move would lose them.
  The Hub then offers **Copy into project** instead: a new thread in the target project, started with the
  portable hand-off of this thread's context. The original thread stays where it is and gets one line linking to
  the copy.
- **R5.** Moving one scratch thread moves only that thread, never other threads in scratch folders.
- **R6.** A move out of a workspace ends every orchestrator role the thread held there. The confirm dialog says so
  by name ("This thread stops being your main orchestrator for `<workspace>`.").

### Designation

- **R7.** Each person has at most one main orchestrator per workspace, in Personal and in each company workspace.
  No main orchestrator is shared by a company.
- **R8.** Any active thread may be designated: **Make my main orchestrator for `<workspace>`**. A thread outside
  that workspace is moved there first (R1–R6), after the person confirms.
- **R9.** Project orchestrators stay optional, one per project per person, with the existing **Use as this
  project's orchestrator** and **Demote**.

### Replace, retire, archive, settle

- **R10.** Designating a new main orchestrator while one exists asks "Settle the current orchestrator
  `<title>`?" with **Settle**, **Keep both** and **Cancel**. **Keep both** leaves the old thread active as an
  ordinary thread. The same question applies to a project orchestrator.
- **R11.** A designated orchestrator is never settled automatically. T3's automatic settlement skips a thread
  while it holds any orchestrator role. A person may still settle it by hand.
- **R12.** The main orchestrator's menu has **Retire** (stop being main; the thread stays), **Replace…** (pick
  another thread, then R10) and **Archive orchestrator** (archive the thread, which also retires it). A project
  orchestrator's menu has **Demote**, **Replace…** and Archive.
- **R13.** Settling, archiving or deleting an orchestrator by hand ends its role, as today.

| Main slot state | Event                         | Next state                     |
| --------------- | ----------------------------- | ------------------------------ |
| None            | designate t                   | Main(t)                        |
| Main(t)         | designate u, answer Settle    | Main(u); t settled             |
| Main(t)         | designate u, answer Keep both | Main(u); t ordinary and active |
| Main(t)         | designate u, answer Cancel    | Main(t)                        |
| Main(t)         | Retire                        | None; t ordinary and active    |
| Main(t)         | Archive orchestrator          | None; t archived               |
| Main(t)         | t settled or deleted by hand  | None                           |
| Main(t)         | T3 automatic settlement sweep | Main(t) (skipped)              |
| Main(t)         | t moved out of the workspace  | None                           |
| any             | restart                       | same (persistent)              |

## Acceptance criteria

1. A No project thread moved to a project of a company workspace appears in that project with its full history and
   then gets the company tools.
2. Moving one scratch thread leaves every other scratch thread where it was.
3. A thread with a worktree gets **Copy into project**, and the original stays unchanged.
4. With a main orchestrator set, designating another thread shows Settle / Keep both / Cancel, and each answer
   gives the result in the table.
5. A main orchestrator idle for longer than the auto-settle window is still active and still designated.
6. The Personal workspace offers **Make my main orchestrator for Personal**.
7. **Archive orchestrator** archives the thread and the sidebar row then shows the onboarding state from
   [PRD-ORCH-onboarding](PRD-ORCH-onboarding.md).

## Mechanism vs default

All of this is mechanism. No company setting changes it. T3's own auto-settle window stays a setting.

## Out of scope

Moving a thread to another machine (that stays `banneret_move_task` and `delegate_task`). Company personas.

## Open points

- **One main per person across machines.** Designation is stored per machine today. Enforcing "one per person per
  workspace" across a person's machines needs a shared record. Agent decision, pending approval: in a company workspace, the relay
  keeps each person's designation (machine id and thread id), and other machines show it as "on `<machine>`"; in
  Personal, which has no relay, it stays per machine.
- Whether a designated main orchestrator counts as an addressable company agent for asks. The code
  already gives it the company tools [apps/server/src/banneret/agents/AgentRelays.ts:113-123].

## Folds into

[map/orchestrators.md](../map/orchestrators.md), "Designation slot", "How a person designates, retires and
replaces", "Thread moves that exist today".

## Sources

Fork files cited above.
