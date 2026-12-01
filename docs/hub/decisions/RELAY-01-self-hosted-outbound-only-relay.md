# RELAY-01: Each company runs its own relay, and the relay never dials a machine

## Status

Approved decision · 2026-12-01

## Context

Banneret Hub needs a shared place for company state: who belongs, which machines joined, chat, Today and Needs
you. An earlier hub server also controlled people's machines (companion, pairing, terminal mirroring). That made
the server a path into every machine and duplicated what T3 Code already does.

## Decision

- Banneret Hub is two parts: the app each person runs (a T3 Code fork) and a **relay** that one company runs for its
  own people.
- Every call starts from a Banneret Hub or a shared machine's pool service. The relay never opens a connection to a
  machine and has no way to run anything on one.
- The contract between them, `/relay/v1`, is open and lives in the public fork. Any server that passes the
  conformance suite is a relay. The reference Go relay is one implementation.
- Each company runs its own relay. The product offers no hosted, shared relay for several companies.
- A machine may join several relays. Each relay is separate: its own key, token, state file and Enterprise
  workspace.

## Boundaries

- Does not decide where chat or the work record lives (see [tasks-and-leases.md](../map/tasks-and-leases.md),
  [chat.md](../map/chat.md)).
- Does not decide when the reference Go relay is published. No publishing gate is written into the product docs.

## Rejected options and why

- **A hub server that controls machines:** a back door into every machine, and a duplicate of T3 Code's own pairing.
- **A hosted multi-tenant relay:** out of scope for the product; each company keeps its own data and access.
- **A relay that pushes to machines:** would need inbound reachability and a run path on every machine.

## Sources

relay-v1/README.md:14; docs/banneret/enterprise.md:72-76, 351-363; relay `internal/hub/enrolment/server.go:1-3`;
apps/server/src/banneret/relay/Enrolment.ts:3-7.
