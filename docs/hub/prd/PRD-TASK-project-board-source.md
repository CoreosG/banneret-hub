# PRD-TASK: Tracker boards as a board source (GitHub Projects)

## Status

Approved PRD · 2026-12-01. The Hub and relay contract are implemented in the feature pull request. The live relay adapter is tracked separately.

Mockup approval · 2026-12-03. The board picker follows the Hub menu pattern with keyboard navigation and search. The board uses the current app theme. Failed tracker writes appear on the card with Retry.

## Current behaviour

- The relay accepts only source `filter` (repositories plus labels) and mode `dev`
  [relay internal/hub/config/config.go:259-264].
- No Projects reader exists in the relay; the contract reserves the flag `status_columns` and does not send it
  [docs/banneret/relay-v1/README.md:409-410].
- The card `kind` `draft` exists in the contract, but nothing produces it on a live board
  [docs/banneret/relay-v1/README.md:434-435].

## Requirements

- R1. A board's source may be a **tracker board**: a board the tracker itself keeps, with its own status field. On
  the GitHub adapter this is one GitHub Project. The filter source stays.
- R2. A board names its source explicitly in relay configuration. The relay never lists every tracker board it can
  read, so a private tracker board never appears to someone the tracker hides it from.
- R3. A board has mode `dev` (today's lifecycle columns) or mode `status`. In mode `status`, the columns are the
  tracker board's status values, in the tracker's order, and each card shows its assignee and due date when the
  tracker has them.
- R4. The relay advertises `status_columns` on the board section when it publishes a project source in either mode.
- R5. A draft item (an entry not yet in a repository) is a card of kind `draft`. If the board names a target
  repository, Take first turns the draft into an issue there and then takes the issue. Without a target
  repository, a draft is read-only.
- R6. Claims stay on issues and pull requests only. On a `status` board the claim chip sits on the card and does
  not move it.
- R7. Writing a status value on take or release is a per-board setting, off by default. When on, the board maps
  "taken" and "released" to status values, and the write runs on the person's own login.
- R8. Valid source and mode pairs are documented in one table: `filter` + `dev`; tracker board + `dev`; tracker
  board + `status`.
- R9. On the GitHub adapter, the relay's repository access gains read access to organisation Projects, and a
  person's own login needs the Projects scope only when a board turns R7 on.

## Acceptance criteria

1. A config naming one Project in mode `status` shows a board whose columns equal that Project's Status options,
   in order.
2. A Project the config does not name never appears in the boards index.
3. Taking a card on a `status` board with R7 off adds the claim chip and leaves the card in its column.
4. With R7 on and "taken" mapped to "In progress", Take moves the item's Status to "In progress" on the person's
   login.
5. Taking a draft on a board with a target repository creates an issue in that repository and the claim is on
   the new issue; on a board without one, Take is not offered.
6. A config pairing a filter source with mode `status` is refused at start with a plain error.

## Mechanism vs default

- Mechanism: tracker-board source, `status` mode, draft conversion, status-write mapping.
- Default: no tracker boards configured; status write off.

## Out of scope

- Boards from trackers other than GitHub through this PRD; a plugin that owns tasks returns its own boards
  ([docs/banneret/plugins.md:89-99]).
- Editing tracker board fields other than status.

## Settled points

- Agent decision. A successful claim or release stands if the status write fails. The card reports the lease outcome and offers to retry the status write for that same lease change. Basis: the claim is shared across boards, and undoing it would change who can take the work.
- Agent decision. The relay publishes one project assignee, selected by its adapter or configuration. The Hub displays that value. Basis: the Hub draws the relay snapshot and has no field-selection policy.

## Open points

- Which person field a `status` card shows as assignee when a Project has several person fields.

## Folds into

[map/boards-and-maps.md](../map/boards-and-maps.md), "Boards: advertisement and configuration".
