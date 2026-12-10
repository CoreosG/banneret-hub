# MACH-01: A machine is one Banneret Hub server joined to a relay; the relay never reaches into it

## Status

Approved decision · 2026-12-01

## Context

An earlier design had a machine-control half: a companion, device pairing and terminal mirroring. It duplicated
what T3 Code already does, and it made the hub server a path into people's machines.

## Decision

- The unit a relay knows is the **machine**: one Banneret Hub server, which joins as a whole.
- A machine reports facts on its heartbeat (id, label, kind, hostname, OS, version, policy fingerprint, sandbox).
  The relay adds the machine's owner and the last-heard time.
- The relay keeps a directory of machines with status and removal. It never connects to a machine and never runs
  anything on one. Starting and steering agents stays with T3's own pairing between a person's app and server.
- Removing a machine revokes that one server's token. It does not touch the physical host or other seats on it.

## Boundaries

- Joining, tokens and signing are RELAY's.
- Shared machines and seats are POOL's.
- The signed machine policy and its sandbox image pins are SAFE's
  ([PRD](../prd/PRD-SAFE-signed-machine-policy.md)). The Hub and the pool host verify the policy and apply its
  pins; the relay side is not built.

## Rejected options and why

- Keep machine control in the relay: it would duplicate T3 and give the relay a way to run code on machines.
- One machine record per workspace: a server joins whole; per-workspace records would let one server look like
  several.

## Sources

relay internal/hub/enrolment/machines.go; docs/banneret/enterprise.md:64-65, 419-430.
