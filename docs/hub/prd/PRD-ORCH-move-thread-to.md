# PRD-ORCH-move-thread-to: the parts of moving a thread and of orchestrator designation that are not built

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

- **R2 (rest).** A move lands in a new worktree of the target project when that project's settings ask for one for
  new threads. A thread that cannot get one lands in the root and says so.
- **R7 (rest).** In a company workspace, the relay keeps each person's main orchestrator as a machine and a thread.
  Designating on one machine replaces the record. Another machine of the same person shows it as "on
  `<machine>`", offers no **Retire** for it, and offers **Make my main orchestrator** as a replacement of that
  record. Personal has no relay and stays per machine. A relay that does not offer the record leaves designation
  per machine, as now.

## Acceptance criteria

1. With the relay record offered, designating a main orchestrator on a second machine of the same person moves the
   record to it, and the first machine shows the main orchestrator "on `<second machine>`".
2. A move into a project whose settings ask for a worktree gives the thread a new worktree of that project.
3. **Archive orchestrator** archives the thread and the sidebar row then shows the onboarding state from
   [PRD-ORCH-onboarding](PRD-ORCH-onboarding.md).

## Mechanism vs default

All of this is mechanism. No company setting changes it.

## Out of scope

Moving a thread to another machine (that stays `banneret_move_task` and `delegate_task`). Company personas.

## Open points

- Whether a designated main orchestrator counts as an addressable company agent for asks. The code
  already gives it the company tools [apps/server/src/banneret/agents/AgentRelays.ts:113-123].

## Folds into

[map/orchestrators.md](../map/orchestrators.md), "Designation slot", "Moving a thread".

## Sources

Fork files cited above.
