# POOL-02: Seats are personal OS accounts; sandboxes are booked on request

**Status:** Approved decision · 2026-12-01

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

## Sources

[scripts/banneret/pool/provision.py:78-143]; [scripts/banneret/pool/sandbox.py:28-81]
