# UI-01: No tracking of human activity

**Status:** Approved decision · 2026-12-01

## Context

The Hub shows a company's people and their agents on Today, Needs you and Team. An earlier design kept a
per-person last-visit time on the relay and a per-person activity time in Today's working block.

## Decision

- A person's presence is only what that person sets: available, focusing, away or off, and a short status line.
- No screen, API, relay store or log derives a person's presence, last-seen time or activity from anything else
  (sign-ins, machine heartbeats, agent sessions, page visits).
- Agent activity may be shown: agent session states, their timestamps, machine connectivity and how long an agent
  has waited on its person.
- "Since your last visit" on Today is kept on the person's own device, per workspace. The relay receives only a
  `since` filter for one call and never stores it.

## Boundaries

- Covers the Hub and its relay only.
- Facts about an agent session (start, last heartbeat, state; kept 30 days) are agent facts and stay allowed; they
  must not be turned into a person's presence. Only the per-person activity field is dropped.
- A company cannot switch this off. It is a fixed rule: no setting changes it. It is not a safety limit and not
  policy.
- Known gap: the relay's own web pages still keep a per-person `visits` table (one last-visit time per person).
  The table and its stored rows are removed: [PRD-RELAY-no-visit-records](../prd/PRD-RELAY-no-visit-records.md).

## Rejected options and why

- **Relay-stored last visit per person:** it records when a person looks at the Hub. Replaced by the device record.
- **Automatic away after inactivity:** it tracks the person. Away is set by the person.
- **Per-person "last active" in Working now:** dropped; the block shows agent sessions and their owners only.

## Sources

[docs/banneret/enterprise.md:107] [docs/banneret/relay-v1/README.md:192-196, 791-792]
[apps/web/src/banneret/relayFeedStore.ts:246-265]
