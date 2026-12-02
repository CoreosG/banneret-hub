# PRD-UI: Today shows the right data in plain words

## Status

Approved PRD · 2026-12-01. Partly built: Working now, `since` and source names are in the map; the stuck cutoff's
shipped default is not.

## Current behaviour (the known gap)

The relay sends the stuck cutoff `foldAfterSeconds` when its configuration sets `stuckFoldSeconds`
([map/today-and-needs-you.md](../map/today-and-needs-you.md)). No relay configuration ships with it set, so Stuck lists
every item up to 20, whatever its age.

## Requirements

- **R6.** The relay's shipped default configuration sets `stuckFoldSeconds` to 7 days (604800). It is enabled out of
  the box and a company may replace it or switch it off. The mechanism holds no value.

## Acceptance criteria

1. With the shipped default configuration, the stuck block carries `foldAfterSeconds` of 604800; with the cutoff
   switched off, it carries none.

## Mechanism vs default

- Mechanism (built): the working-state filter, `since`, the source `label`, the stuck cutoff and board filter.
- Default: the mechanism holds no stuck cutoff value. The shipped default configuration sets 7 days; it is enabled
  out of the box and a company may replace it or switch it off.

## Out of scope

- Which health lines the relay emits on its own (the fixed host and GitHub lines): PRD-PLUG-neutral-1-provider-seams.
- Which stuck rules exist and their timers: TASK, [PRD-TASK-configurable-board-and-lease-rules](PRD-TASK-configurable-board-and-lease-rules.md).

## Settled points

- "Waiting" means waiting on anyone, as the relay state `waiting` means today
  [docs/banneret/relay-v1/README.md:817].
- Agent decision: the Hub folds Stuck itself from the relay's cutoff, carried as `foldAfterSeconds` in the stuck
  block and set by the relay setting `stuckFoldSeconds`. Basis: the Hub already holds the clock and the expand state,
  and an absent field means no rule (mechanism holds no value).
- Agent decision: a source's name travels with each thing that names it (tile `label`, alarm `sourceLabel`,
  not-measured `label`), because a webhook source with no measurement has no tile to look it up from, and the
  webhook body stays closed so a sender cannot set it.
- Agent decision: a stuck item with no task belongs to no board, so it shows only under "All boards". Basis: the
  contract gives an item a board only through its task.
- Agent decision: the Hub also drops idle, stopped and not-heard-from rows itself. Basis: a relay that has not
  changed would otherwise list them.

## Open points

None.

## Folds into

[map/today-and-needs-you.md](../map/today-and-needs-you.md).

## Sources

[relay internal/hub/relayviews/relayviews.go:259-327, 377-414] [relay internal/hub/enrolment/needs.go:435-441]
