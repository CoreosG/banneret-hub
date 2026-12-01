# TASK-01: The work tracker is the work record

## Status

Approved decision · 2026-12-01

## Context

The Hub needs tasks, leases and decisions without becoming a second project-management tool. Companies already
keep work in a tracker. Chat needs a fast store that a tracker is poor at.

## Decision

- The company's work tracker holds tasks, leases (claims and releases), pull requests and decisions. GitHub is the
  shipped adapter; a plugin can own tasks instead.
- The relay keeps no task database. It reads the tracker, derives boards, leases and maps, and holds only caches it
  can rebuild (heartbeats, read caches).
- Conversation about a task, including task threads, lives on the relay. Outcomes that matter (decisions, status,
  release notes) are written to the tracker.
- Every tracker write by a person or by that person's agent is made on the person's own login, from their own
  Hub. A company persona is the exception: it writes under its own bot identity, and every action records who
  was controlling it ([ORCH-02](ORCH-02-company-personas.md)). The relay has no write endpoint for takes or
  releases.

## Boundaries

- Does not decide which tracker entries are tasks (board sources, [TASK-03](TASK-03-boards-from-configuration.md)).
- Does not cover chat storage rules ([chat](../map/chat.md)).

## Rejected options and why

- A task database in the product: companies already keep work in a tracker, and a second store would drift
  from it and need syncing both ways. A third party may build one as a plugin.
- Task discussion only on tracker issues: an earlier design; replaced by relay chat linked to tasks.
- Relay writes through a shared bot account for people's takes and releases: a person's writes must carry that
  person's own identity. (A company persona's own bot identity is the exception above.)

## Sources

[docs/banneret/relay-v1/README.md:411-412, 474-478]; [apps/server/src/banneret/lease/LeaseService.ts:17-18];
[docs/banneret/relay-v1/README.md:1205-1213].
