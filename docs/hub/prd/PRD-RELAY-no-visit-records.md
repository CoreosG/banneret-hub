# PRD-RELAY: The relay stores no person's visit times

## Status

Approved PRD · 2026-12-01. Not built.

## Current behaviour

- `durable.db` has a `visits` table: one `last_visit_at` per person [relay `internal/hub/store/durable.go:215`].
- The relay's web pages write it when a person leaves a live page [web/events.go:48, 127; auth/service.go:299-303].
- Sign-in reads it into the viewer [auth/service.go:253-258]. Shipped and the GitHub poll use it
  [source/github/contribute.go:75, 152-153; source/github/poll_work.go:38; view/view.go:32; board/board.go:125].
- The `/relay/v1` contract already keeps the visit boundary on the device and forbids storing it
  [relay-v1/README.md:190-203]. Only the relay's own web pages use the table.
- The relay forgets a machine's activity facts after 30 days of silence, and keeps 30 days of branch history. The
  30 days is a constant, not a setting [relay `internal/hub/source/workspaces/store.go:22, 178-179, 263-271`].

## Requirements

- R1. The `visits` table, its reads and its writes are removed. The store schema version goes up, and an old store is
  wiped (no migration, [RELAY-02](../decisions/RELAY-02-no-backwards-compatibility-before-launch.md)).
- R2. The relay's web pages keep a "since your last visit" boundary, if they keep one, in the browser only (as the
  Hub does), and send it as a request parameter that the relay never stores or logs.
- R3. No relay table, cache key or log line holds a time derived from a person's page views, sign-ins (beyond
  session expiry and the audit log), or presence.
- R4. The GitHub poll no longer uses the oldest visit to bound its reads; it uses a fixed look-back.
- R5. Retention of machine and agent activity facts is a company setting; a new relay starts at 30 days.

## Acceptance criteria

1. A fresh `durable.db` has no `visits` table and no column holding a person's last visit.
2. Opening and leaving relay pages changes no stored row.
3. Shipped on the relay home page still filters by a boundary the browser sends.
4. Grep of the relay finds no `LastVisit`, `SetLastVisit` or `OldestLastVisit`.
5. A new relay forgets a silent machine's activity facts after 30 days; with the retention setting at 10 days, after
   10 days.

## Mechanism vs default

- R1–R4: mechanism change only; no setting.
- R5: activity-fact retention is a company setting; a new relay starts at 30 days.

## Out of scope

Agent session facts (start and last-seen times of agent sessions) stay, within the R5 retention; they are agent facts. No screen may derive a
person's presence from them ([team-and-office.md](../map/team-and-office.md)).

## Settled points

- The value of R4's fixed look-back belongs with the task poll (tasks-and-leases.md); this PRD does not set it.

## Open points

None.

## Folds into

[relay-data-and-config.md](../map/relay-data-and-config.md).

## Sources

relay-v1/README.md:190-203.
