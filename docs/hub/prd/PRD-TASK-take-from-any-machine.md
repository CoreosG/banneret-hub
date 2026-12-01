# PRD-TASK: Take from any machine, by button, agent or orchestrator

## Status

Approved PRD · 2026-12-01. Partly built.

## Current behaviour

Shipped (see [map/tasks-and-leases.md](../map/tasks-and-leases.md), "Take routing"):

- Take runs on any connected machine of the same person that joined the same relay, with no checkout
  [apps/web/src/banneret/leaseRoute.logic.ts:82-141].
- Agents take through the lease tools; a successful Take sends the task to the person's orchestrator; an agent
  can move a task to another machine with `banneret_move_task` [docs/banneret/agents.md:294-349],
  [docs/banneret/enterprise.md:152-169].

Not shipped:

- When a company plugin owns tasks, Take only claims: no hand-off to an orchestrator follows
  [apps/server/src/banneret/lease/LeaseService.ts:986-988], [docs/banneret/agents.md:240-241].
- That Take runs on the page's own machine only and is on the Task tab only, not in the board card menu
  [apps/web/src/banneret/leaseRoute.logic.ts:143-177], [docs/banneret/agents.md:244].
- The machine picker lists machines only for `github` task refs [apps/web/src/banneret/leaseRoute.logic.ts:97];
  that gap is owned by PRD-PLUG-neutral-1-provider-seams.

## Requirements

- R1. Take behaves the same whoever owns tasks: after a successful claim at a company plugin, the Hub sends the
  task to the person's orchestrator by the same routing table as the built-in path, unless "Just claim it" is set.
- R2. Take and Release for plugin-owned tasks are offered from the board card menu as well as the Task tab.
- R3. (Removed: owned by PRD-PLUG-neutral-1-provider-seams.)
- R4. (Removed: already ships; see [map/tasks-and-leases.md](../map/tasks-and-leases.md).)

## Acceptance criteria

1. With a plugin owning tasks, Take on a card returns the plugin's `claimed` and opens the orchestrator thread
   that received the task.
2. With "Just claim it", the same Take sends nothing.
3. The board card menu shows Take on a plugin-owned task.

## Mechanism vs default

All mechanism. Default routing table as shipped.

## Out of scope

- Moving a running provider session between machines (the move hands off by branch and note).

## Open points

None.

## Folds into

[map/tasks-and-leases.md](../map/tasks-and-leases.md), "Take routing" and "Take and Release at a company tracker".
