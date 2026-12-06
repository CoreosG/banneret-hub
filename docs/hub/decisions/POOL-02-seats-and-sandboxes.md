# POOL-02: Seats are personal OS accounts; sandboxes are booked on request

**Status:** Approved decision · 2026-12-01. Amended 2026-12-06: the boundary on personal machines, the account
rule and the sign-ins rule. Approved amendment · 2026-12-06. See [Amendment](#amendment).

## Context

People sharing one server must not be able to use each other's provider sign-ins, storage or limits. Sandboxes are short-lived and scarce, so they are shared through a queue.

## Decision

- Each person on a shared machine gets a **seat**: a separate OS account with its own home, quota, slice limits and Banneret Hub server. The person signs in to providers inside the seat.
- A seat joins the company as a machine of its own. Removing it does not touch the host or other seats.
- A sandbox is booked on request, first come, first served, and runs under the owner's seat account, or an
  account the host administrator maps to that person in `runner.accounts`.
- A sandbox uses its owner's own sign-ins, made in the owner's own OS account on the shared machine and taken
  read-only from there ([PRD-POOL-sandbox-sign-ins](../prd/PRD-POOL-sandbox-sign-ins.md)).
- Requiring a sandbox for every session is an opt-in company setting, off by default ([PRD-POOL-sandbox-required-setting](../prd/PRD-POOL-sandbox-required-setting.md)).
- The shipped sandbox runtime is rootless Podman with the gVisor runtime, no capabilities, no host mounts and a loopback port.

## Boundaries

- Does not cover sandboxes on personal machines.
- The host administrator can read everything on the machine; the product says so and does not try to hide it.

## Rejected options and why

- Every agent session inside a sandbox (an earlier direction): heavier than needed; kept as an opt-in setting.
- A shared service account for everyone: lets people use each other's sign-ins.
- A separate stronger "community" tier for strangers: not approved; per-host switches replace the tier ([PRD-POOL-host-switches](../prd/PRD-POOL-host-switches.md)).

## Amendment

Amended 2026-12-06 and approved by merging the pull request that carries it. It supersedes these parts of the
record as first approved:

- The boundary "Does not cover sandboxes on personal machines." A sandbox may run on a machine its owner owns.
  It runs under the owner's own OS account. Its sign-in folders are mounted read-only under the rules that seats
  follow: a source owned by the owner's own account, no symlinks, each opened folder locked in place and checked before
  launch and during recovery. Company limits on such a machine are enforced by a machine its owner controls.
- The decision point that a sandbox runs under the owner's seat account, or an account mapped in
  `runner.accounts`. A person with no seat may also book, in outside control mode only, under a fresh throwaway
  OS account made for that one booking and removed at cleanup.
- The decision point that a sandbox uses its owner's own sign-ins. In outside control mode the sandbox holds none.
  The agent keeps running on the person's own machine.

"A shared service account for everyone" stays rejected. A throwaway account belongs to one booking and is never
shared or reused, because bookings that shared an account could reach each other's containers.

The other points and boundaries are unchanged. The requirements are in
[PRD-POOL-sandbox-sign-ins](../prd/PRD-POOL-sandbox-sign-ins.md#sandboxes-on-personal-machines) and
[outside control mode](../prd/PRD-POOL-sandbox-sign-ins.md#outside-control-mode).

## Sources

[scripts/banneret/pool/provision.py:78-143]; [scripts/banneret/pool/sandbox.py:28-81]
