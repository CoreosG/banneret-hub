# PRD-ORCH-move-thread-to: move a thread, and designate, replace, retire and archive orchestrators

## Status

Approved PRD · 2026-12-01. Partly built. Moving a thread, copying it, designating in Personal, replacing,
retiring, archiving and the settlement skip are built and described in
[map/orchestrators.md](../map/orchestrators.md).

## Current behaviour

- A move lands in the target project's root, or in a new folder in No project. It never creates a worktree, even
  when the project's settings ask for one for new threads [apps/server/src/banneret/ThreadMove.ts:168-228].
- Designation is stored per machine, per workspace, in `orchestrators.json`
  [apps/server/src/banneret/OrchestratorState.ts:11-40]. A person with three machines can have three main
  orchestrators in one company workspace. Personal has no relay, so it is per machine by nature.
- The relay holds no designation, so no machine shows that another machine holds the person's main orchestrator.
- **Archive orchestrator** archives the thread and ends the role. The company sidebar row then reads **Main
  orchestrator**, and opening it creates a new main without asking; the onboarding state does not exist
  [apps/web/src/banneret/EnterpriseSidebarRows.tsx:109-121].

## Requirements

- **R2 (rest).** A move makes the thread's folder a new worktree of the target project when the project's
  settings ask for one.

## Acceptance criteria

7. **Archive orchestrator** archives the thread and the sidebar row then shows the onboarding state from
   [PRD-ORCH-onboarding](PRD-ORCH-onboarding.md).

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
