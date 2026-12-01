# RELAY-02: No backwards compatibility before launch; only the plugin contract is versioned after

## Status

Approved decision · 2026-12-01

## Context

Nothing is launched. Every relay, Hub, fake relay and spec copy belongs to people who can update them together.
Compatibility work (migrations, version negotiation, old fields) protects no real user and slows every change.

## Decision

- Before public launch, the relay and Banneret Hub keep no backwards compatibility: no store migrations, no
  compatibility shims, no version negotiation, no old fields kept alive.
- A contract change moves the relay, the Hub, the fake relay, the conformance suite and the spec together, in the
  fork first.
- `/relay/v1` and every `version` field in the contract name the current shape only. They promise nothing about
  older shapes.
- The capabilities document and its feature flags say which features a relay has; they never stand for a contract
  version, and a new field comes with no new-version promise.
- When the relay's store schema changes, the relay starts from an empty store. A backup restores only into the same
  schema; it is never migrated.
- Losing relay data on a schema change is accepted before launch. The relay operator owns durability.
- After launch, only the external plugin contract gets versioning and a deprecation policy.
- Making a new field optional during a rollout is allowed as an engineering choice. It is not a promise.

## Boundaries

- Does not cover data on a person's own machine; avoiding needless wipes there is ordinary care, not a rule.
- Does not set the plugin contract's versioning policy (see
  [PRD-PLUG-plugin-contract-versioning](../prd/PRD-PLUG-plugin-contract-versioning.md)).

## Rejected options and why

- **Additive minor versions with old fields kept:** carries shapes for clients that do not exist.
- **Store migrations:** before launch every store belongs to people who can start fresh or restore a backup of the
  same schema; losing chat and alarm history on a schema change is accepted (see
  [RELAY-04](RELAY-04-relay-data-and-backups.md)).
- **Fork working rules that every release works against the live relay, or loads the previous release's
  file:** they promise compatibility this decision rules out.

## Sources

relay `internal/hub/store/durable.go:66-74, 138-140`; store/durable_backup.go:263-268; FAKE.md:163-167.
