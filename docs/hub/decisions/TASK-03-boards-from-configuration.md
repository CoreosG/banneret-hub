# TASK-03: Boards come from relay configuration

## Status

Approved decision · 2026-12-01

## Context

One board for all work is too much to read, and teams outside engineering plan in the tracker's own boards. A fixed
list of domains in a repository cannot serve other companies.

## Decision

- A relay serves the boards its configuration lists, in order. It never discovers boards, so nothing private
  appears by accident.
- A board has a source and a mode. Sources: a filter (repositories and labels) and, on GitHub, one Project. Modes:
  `dev` (lifecycle columns) and `status` (the tracker board's own columns).
- A task is any entry the board's source returns. No label is required by the product.
- A task on two boards is one task with one claim.
- Taking a task never writes a tracker status by itself. On a `dev` board the claim moves the card to Taken; on a
  `status` board the card stays in its column. Writing a tracker status on take or release is a per-board setting,
  off by default.

## Boundaries

- Column and status rules are configuration (PRD-TASK-configurable-board-and-lease-rules).
- Not built: tracker boards, label-free tasks and the per-board status write; see
  [PRD-TASK-project-board-source](../prd/PRD-TASK-project-board-source.md).
- Plugin-owned boards come from the plugin ([docs/banneret/plugins.md:89-99]).

## Rejected options and why

- Publishing every Project of the organisation: would show private Projects to everyone who has joined.
- Projects as a separate tracker: they are part of GitHub.
- A domain list in the product's repository: not configurable per company.
- A built-in "All" board: a company that wants one configures a board over every repository.

## Sources

[relay internal/hub/config/config.go:193-237]; [docs/banneret/relay-v1/README.md:412-423];
[prd/PRD-TASK-project-board-source.md](../prd/PRD-TASK-project-board-source.md).
