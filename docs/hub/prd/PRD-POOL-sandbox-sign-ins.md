# PRD-POOL: Sandboxes use the owner's own sign-ins from their seat

**Status:** Approved PRD · 2026-12-01. Not built.

## Current behaviour

- `podman run` mounts nothing and passes no credentials. The container's Hub home is `/tmp/banneret` inside the container [scripts/banneret/pool/sandbox.py:53-59].
- The host guide says no host home is mounted [docs/banneret/pool-host.md:86].
- The Pool card tells the person to sign in to providers inside the sandbox [apps/web/src/banneret/SandboxControls.tsx:67-71].

## Requirements

- R1. A sandbox gets the provider sign-in directories of the booking owner's own seat, mounted read-only.
- R2. Only the owner's own OS account on the shared machine is a source: their seat, where they signed in to their providers and Banneret Hub themselves. Never another person's account, and never a shared account.
- R3. The host administrator lists which sign-in directories are mounted (for example Claude's and Codex's config folders) in the root-owned host file. The mechanism holds no value: an empty list mounts nothing. The shipped default template (the example host file) lists the sign-in folders named by each built-in provider profile; a host administrator may replace or empty it.
- R4. If a listed directory is missing in the seat, the sandbox starts without it and the booking card says which sign-in is missing.
- R5. Bookings run through `runner.accounts` (no managed seat) use the home of the account the host administrator maps to that person, the same way.
- R6. The Pool card and the host guide describe this, and stop telling people to sign in inside the sandbox when sign-ins are mounted.

## Acceptance criteria

1. With Claude's folder listed and present in the seat, a new sandbox runs a Claude turn without a sign-in step.
2. Inside the sandbox, writing to the mounted folder fails.
3. A sandbox for person A never contains files from person B's home.
4. With an empty list, behaviour matches today.

## Mechanism vs default

Mechanism: read-only mount of listed directories from the owner's seat. The mechanism holds no value: an empty list mounts nothing. The shipped default template (the example host file) lists the sign-in folders named by each built-in provider profile; it is enabled out of the box and a host administrator may replace it or empty it. Safety: read-only, owner-only.

## Out of scope

The relay or Hub holding, copying or proxying credentials. Token refresh inside the sandbox.

## Open points

- Read-only mounts may break providers that refresh tokens in place. Real unknown: needs a check per provider.

## Folds into

[map/pool-and-shared-machines.md](../map/pool-and-shared-machines.md), "Sandboxes".

## Sources

See the code citations above.
