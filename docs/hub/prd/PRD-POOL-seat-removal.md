# PRD-POOL: Removing a seat

## Status

Approved PRD · 2026-12-01. Built, not yet run on a real host. The Offer a machine page previews a removal and shows the command; it appears once the relay lists seats, which the relay does not do yet. The behaviour is in [map/pool-and-shared-machines.md](../map/pool-and-shared-machines.md), "Seats".

- Agent decision, pending review: no seat suspension or expiry timers ship, because their periods were never approved.
- Agent decision, pending review: the app call for seat removal is the seat list in the pool management view. Nothing starts a removal remotely.
- Agent decision, pending review: a host lists a seat being removed as `suspended` until its login is locked, so the app does not call it removed while the command is still working.
- Agent decision, pending review: the relay numbers seats, so the page names no person.
- Agent decision, pending review: the host revokes the seat's machine by signing its own Leave with the credential in the seat's home; if that fails the seat stays locked, the command exits with an error and `--purge` waits.
- Agent decision, pending review: a removed seat's account is locked and kept, so its login and UID are never reused; the same person gets a new seat under a new login.

## Current behaviour

- The host kit can create a seat but has no command to stop, lock or remove one [scripts/banneret/pool/banneret:21-37].
- The host reports every seat as `ready_to_join`; nothing produces `active`, `suspended` or `removed` [scripts/banneret/pool/facts.py:86].
- The web page has labels for all six states [apps/web/src/banneret/PoolPage.tsx:19-26]. The contract README describes suspension, a 7-day expiry of unused seats and a 14-day home purge; none of it is built [relay-v1/README.md:1886-1891].

## Requirements

- R1. A host command `banneret pool seat-remove <person> --apply` stops and disables `banneret-seat-<uid>.service`, ends the seat's running sandboxes through normal cleanup, locks the account, removes the slice drop-in and marks the seat removed in `seats.json`.
- R2. The next host report no longer lists the seat, so the relay drops its quota row and frees its place in `workspaceLimits.max`.
- R3. The seat's machine token is revoked through the normal machine revocation (see [workspaces and enrolment](../map/workspaces-and-enrolment.md)).
- R4. Removal touches nothing outside that seat: other seats, their homes, their quota projects and the host's services stay as they are.
- R5. Deleting the home and quota project is a separate, explicit step of the same command (`--purge`). Without it the home stays, unreadable to others.
- R6. Every step is idempotent and checks its starting state, so a repeated or interrupted run finishes the job.

## Acceptance criteria

1. After `seat-remove --apply`, the seat service is inactive, the login is locked and the person's Pool card no longer shows the seat.
2. Another seat on the same host keeps running with an unchanged home and quota.
3. The removed seat's machine can no longer call the relay.
4. Running the command twice gives the same result with no error.
5. `--purge` deletes the home and quota project; without it both remain.

## Mechanism vs default

Mechanism only. No timers ship.

## Out of scope

Suspension and automatic expiry of unused seats.

## Open points

- Whether the product should offer suspension and automatic expiry, and with what periods. The 7-day and 14-day values in the contract README were never approved. Real unknown.
- Whether removal should also be started from the Offer a machine page (the relay would only record the request; the host still acts). Today the page only shows the command.

## Folds into

[map/pool-and-shared-machines.md](../map/pool-and-shared-machines.md), "Seats".

## Sources

[scripts/banneret/pool/provision.py:78-143]; [relay-v1/README.md:1886-1891]
