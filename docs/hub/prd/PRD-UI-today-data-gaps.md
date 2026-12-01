# PRD-UI: Today shows the right data in plain words

## Status

Approved PRD · 2026-12-01. Partly built: the Hub side ships and is in the map; the relay side is not built.

## Current behaviour (the known gap)

The Hub and the contract are built ([map/today-and-needs-you.md](../map/today-and-needs-you.md); contract in
`docs/banneret/relay-v1/`). The relay does not send what they accept:

1. **Working now.** The relay adds every live session to Working now and maps every state other than working,
   waiting, idle, uncertain and not heard from to `stopped`
   [relay internal/hub/relayviews/relayviews.go:259-271, 316-327]. Idle sessions are also listed. A row carries no
   `since`. The Hub drops the states itself and shows no duration.
2. **Health names.** The relay sends no source `label`, `sourceLabel` or not-measured `label`. The Hub names a source
   by its id spoken aloud.
3. **Stuck.** The relay sends no cutoff, so Stuck lists every item up to 20, whatever its age
   [relay internal/hub/enrolment/needs.go:435-441].

## Requirements

- **R1.** The relay leaves out idle, stopped and not-heard-from sessions from Working now. (Team still shows them.)
- **R3.** The working item carries `since` (UTC), the time the agent entered its state. It is an agent fact, allowed
  under [UI-01](../decisions/UI-01-no-human-activity-tracking.md).
- **R5.** A health source in `hub.json` gains an optional `label` (plain words, at most 80 characters). The relay
  puts it in the source's tile `label`, in `sourceLabel` on its alarms and in `label` on its not-measured lines.
- **R6.** The stuck cutoff is a relay setting (`stuckFoldSeconds`). The mechanism holds no value. The relay's shipped
  default template sets 7 days; it is enabled out of the box and a company may replace it or switch it off. The relay
  sends `foldAfterSeconds` in the stuck block when a cutoff is set, and omits it otherwise.

## Acceptance criteria

1. With one working, one waiting, one idle and one stopped session, on four machines, the relay's Working now lists
   two rows.
2. Each Working now row carries `since`, and it changes when the agent changes state.
3. A health source with `label: "CI queue"` has "CI queue" on its tile and on its alarms and not-measured lines.
4. With the shipped default template, the stuck block carries `foldAfterSeconds` of 604800; with the cutoff switched
   off, it carries none.

## Mechanism vs default

- Mechanism: the working-state filter, `since`, the source `label`, the stuck cutoff and board filter.
- Default: the mechanism holds no stuck cutoff value. The shipped default template sets 7 days; it is enabled out
  of the box and a company may replace it or switch it off.

## Out of scope

- Which health lines the relay emits on its own (the fixed host and GitHub lines): PRD-PLUG-neutral-1-provider-seams.
- Which stuck rules exist and their timers: TASK, [PRD-TASK-configurable-board-and-lease-rules](PRD-TASK-configurable-board-and-lease-rules.md).

## Settled points

- "Waiting" means waiting on anyone, as the relay state `waiting` means today
  [docs/banneret/relay-v1/README.md:803].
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
