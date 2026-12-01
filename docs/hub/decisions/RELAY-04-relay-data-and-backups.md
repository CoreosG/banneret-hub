# RELAY-04: What the relay keeps, and backups

## Status

Approved decision · 2026-12-01

## Context

The relay holds team state that has no other home (chat, DMs, alarm history), and state it can rebuild (tracker
facts, health, activity). Operators need to know which is which and who protects it.

## Decision

- The work tracker keeps the work record: tasks, pull requests, claims and decisions. The relay database keeps
  conversations, short-lived team state and the Hub's own people and machine records.
- The relay can always start from an empty data directory and the company keeps working. Data only the relay held
  is lost then.
- Keeping relay data is the relay operator's job. The relay offers optional `backup` and `restore` commands. It never
  schedules, requires or checks them. What the commands back up is in
  [relay-data-and-config.md](../map/relay-data-and-config.md).

Reason: backup timing, place and retention differ per company and per host. A relay that schedules or demands
backups would impose one company's policy and would need storage the relay does not own.

## Boundaries

- Where a company keeps its backups is that company's choice, not product behaviour.

## Rejected options and why

- **Backups required or scheduled by the relay:** policy, and an operator choice.
- **Chat on the work tracker:** short-lived chat does not belong in the work record.

## Sources

relay `cmd/hub/backup.go`; `internal/hub/store/durable_backup.go:121-200, 225-310`; docs/banneret/enterprise.md:367-378.
