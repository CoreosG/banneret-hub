# TASK-02: Leases are folded from tracker comments

## Status

Approved decision · 2026-12-01

## Context

A lease must survive a relay rebuild, work from any machine, be visible to anyone reading the tracker, and resolve
two people pressing Take in the same second, without a lock server.

## Decision

- A lease is line 1 of a tracker comment (`claim:` / `release:`), plus an assignee and a claim label. There is no
  hidden marker and no local journal.
- Every reader runs the same fold over comments, assignees and labels. The earliest standing claim wins; later
  claimants withdraw themselves.
- An edited protocol comment counts for nothing, because tracker users with write access can edit others'
  comments.
- A plain assignee is not a lease. Assignment made outside the protocol never blocks Take.
- Parts that disagree for longer than a 60-second settle window read as `incomplete`, and the person can Finish or
  Withdraw.
- One set of fixtures defines the fold; the Hub and the relay must both pass them.

## Boundaries

- Built: the fold ships ([map/tasks-and-leases.md](../map/tasks-and-leases.md)).
- Clock values and takeover: [TASK-05](TASK-05-takeover-and-lease-clocks.md).
- Release reasons and labels are configuration ([PRD-TASK-configurable-board-and-lease-rules](../prd/PRD-TASK-configurable-board-and-lease-rules.md)).
- A plugin that owns tasks uses its own claim record ([docs/banneret/plugins.md:89-129]).

## Rejected options and why

- A Git ref as a claim lock: it needs push rights on the repository and is invisible to people reading the
  tracker. The 10-second read-back already settles races.
- Assignee alone as the lease: many issues are assigned outside the protocol; it would block work silently.
- A lease on a Project draft through its own assignee: a second protocol with no claim, race rule or reason.

## Sources

[docs/banneret/relay-v1/README.md:488-628]; [relay internal/hub/claims/claims.go:272-413];
[docs/banneret/relay-v1/fixtures/lease-fold/].
