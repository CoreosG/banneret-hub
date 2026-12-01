# TASK-04: Build maps come from plan files

## Status

Approved decision · 2026-12-01

## Context

A company with several products needs several build maps. The relay must not parse prose, and a map must show
live progress without a second status store.

## Decision

- A build map is built from a machine-readable plan file in the public stage-plan format. The file holds stages,
  items, what each item rests on and the task behind each item. It holds no status.
- Status comes live from the tracker through the task; structure changes only when the plan file changes.
- A relay may serve several plans, from any repository it can read. An item may rest on an item in another plan.
- Plans and boards are linked through tasks only.
- No plan configured means no map; the Hub then shows how to set one up.
- A broken plan is never shown as an empty one.

## Boundaries

- An "Unplanned" lane and orchestrator-proposed plan changes are open ideas, not part of this decision.
- Not built: several plans, cross-plan links and the setup guide; see
  [PRD-TASK-build-maps](../prd/PRD-TASK-build-maps.md).
- Who sees which items follows role scope ([roles](../map/roles-and-permissions.md)).

## Rejected options and why

- Reading the specification's prose or a backlog census: not machine-checkable and went stale.
- Storing status in the plan: two sources of truth.

## Sources

[docs/banneret/relay-v1/README.md:635-729]; [relay internal/hub/enrolment/map.go:20-31];
[prd/PRD-TASK-build-maps.md](../prd/PRD-TASK-build-maps.md).
