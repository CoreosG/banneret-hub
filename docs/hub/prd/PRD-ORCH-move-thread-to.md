# PRD-ORCH-move-thread-to: move a thread, and designate, replace, retire and archive orchestrators

## Status

Approved PRD · 2026-12-01. Partly built. Moving a thread, copying it, designating in Personal, replacing,
retiring, archiving and the settlement skip are built and described in
[map/orchestrators.md](../map/orchestrators.md). The machine-grouped destination picker, including search
and disabled reasons, is folded into “Moving a thread” on that page. Cross-machine moves remain out of scope.

## Current behaviour

- A move lands in the target project's root, or in No project in the folder the thread already works in. It never
  creates a worktree or a new folder, even when the project's settings ask for one for new threads
  [apps/server/src/banneret/ThreadMove.ts].
- Designation is stored per machine, per workspace, in `orchestrators.json`
  [apps/server/src/banneret/OrchestratorState.ts:11-40]. A person with three machines can have three main
  orchestrators in one company workspace. Personal has no relay, so it is per machine by nature.
- The relay holds no designation, so no machine shows that another machine holds the person's main orchestrator.

## Requirements

- **R2 (rest).** A move makes the thread's folder a new worktree of the target project when the project's
  settings ask for one.

## Acceptance criteria

1. A move into a project whose settings ask for a worktree for new threads makes the thread's folder a new
   worktree of that project.

## Agent decisions (pending approval)

- **Recognize the server's old scratch project.** The sidebar and **Move to…** will show the saved project
  for `.t3/scratch` under the server account's home or its canonical path alongside the current scratch project
  in one **No project** row. Existing thread and task bindings stay in place. The server will refuse to create
  scratch under the upstream data directory. Basis: presentation keeps old threads findable and avoids
  creating new scratch records in the upstream directory.

- **A project named No project is shown as No project (project).** Its path also appears in the
  picker, so the machine's No project and an ordinary project with that name are easy to tell apart.

- **The copy rule covers a thread's own folder only.** Uncommitted changes in a project's shared root belong to
  every thread of that project, so a move leaves them where they are, and a copy would not carry them either.
  Basis: a thread working in the shared root has nothing of its own to lose; the rule exists so a move never
  strands work that only that thread holds (a worktree, or files in its No project folder).
- **Agents work in their own workspace and No project only.** `banneret_thread_move` and `banneret_orchestrator`
  refuse a project or workspace of another workspace. Basis: an agent acts for its person inside the workspace its
  thread belongs to; crossing workspaces stays a person's choice in the menu.

## Mechanism vs default

All of this is mechanism. No company setting changes it.

## Out of scope

Moving a thread to another machine (that stays `banneret_move_task` and `delegate_task`). Company personas.

## Settled points

- **One main per person across machines.** Designation is stored per machine today. In a company workspace, the
  relay keeps each person's designation (machine id and thread id), and other machines show it as "on
  `<machine>`"; in Personal, which has no relay, it stays per machine.

## Open points

- Whether a designated main orchestrator counts as an addressable company agent for asks. The code
  already gives it the company tools [apps/server/src/banneret/agents/AgentRelays.ts:113-123].

## Folds into

[map/orchestrators.md](../map/orchestrators.md), "Designation slot", "Moving a thread".

## Sources

Fork files cited above.
