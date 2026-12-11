# PRD-POOL: Per-host switches instead of the staff/community level

## Status

Approved PRD · 2026-12-01. Built: R1 to R6, in this repository (#342) and in the relay (banneret-platform #925). The Pool card shows counts only; listing the names that `showNames` allows is a follow-up (#587).

## Current behaviour

- Each shared machine has two switches, `workspaces` and `showNames`, in the relay config and in the host file. A switch is on only when both say `on` [relay internal/hub/pool/config.go:171-197] [packages/banneret-relay-fake/src/pool.ts:188-189].
- With `workspaces` off, seat requests and approvals return 403 `not_offered` [relay internal/hub/pool/store.go:163-186] [relay internal/hub/pool/founder.go:117], the Pool card has no request button [apps/web/src/banneret/PoolPage.tsx:144] and the host refuses to prepare a seat [scripts/banneret/pool/provision.py:106-111].
- With `showNames` off, the relay sends holder and waiting counts with empty lists. With it on, the lists carry person IDs [relay internal/hub/pool/view.go:75-87]. The Pool card shows the counts in both cases [apps/web/src/banneret/PoolPage.tsx:101-104].
- The template pack has a second host template with both switches off [pool-host-sandboxes-only.json](../../banneret/template-pack/pool-host-sandboxes-only.json).
- Sandbox sizes are an open map of name to `{cpu, memory, disk}`, with slots per name [relay-v1/openapi.yaml, `PoolSizeCeilings` and `PoolSlots`] [packages/contracts/src/banneretPoolFounder.ts:28]. The Pool page offers every size that has slots [apps/web/src/banneret/SandboxControls.tsx:273-322].
- No `level` field remains. The relay creates its pool tables on a fresh store and refuses a partial or older pool schema, so an operator wipes an older pool store [relay internal/hub/pool/schema.go:45-70].

## Requirements

- R1. Replace `level` with two per-host switches: `workspaces: on|off` (seats may be requested and approved) and `showNames: on|off` (holders and the queue show person IDs).
- R2. The host file holds the same switches. The effective value is `off` if either side says `off`.
- R3. Every check that read `level == "staff"` reads the matching switch instead.
- R4. The shipped default template pack also carries a second host template, `workspaces: off`, `showNames: off`, that a company may choose instead of the default one; the mechanism holds no value. "Community" is not a product word.
- R5. Sandbox sizes are an open map of size name to `{cpu, memory, disk}` and slots per name, in the relay contract, the fork contract and the host kit.
- R6. No compatibility: the old `level` field is removed; the pool store is wiped on the schema change.

## Acceptance criteria

1. A host with `workspaces: on` and `showNames: off` accepts seat requests and shows the queue as counts only.
2. A host with `workspaces: off` returns 403 `not_offered` to a seat request, and the Pool card has no request button.
3. A relay asking `workspaces: on` for a host whose file says `off` gets `off` as effective value.
4. A config with sizes `{gpu: …}` validates, and the Pool page offers "gpu".
5. No string `staff` or `community` remains in pool code paths.

## Mechanism vs default

Both switches are mechanisms. The mechanism holds no value. The shipped default template sets `workspaces: on` and `showNames: on`; it is enabled out of the box and a company may replace it or switch it off. The host file cap is safety.

## Out of scope

A stronger isolation tier for strangers (gVisor validation, VMs). That is not approved.

## Settled points

- A third switch, `noSeatBookings`, lets people with no seat book sandboxes on a host. It follows the same rule as the two above: `off` if either side says `off`. Its requirements are in [PRD-POOL-sandbox-sign-ins](PRD-POOL-sandbox-sign-ins.md#outside-control-mode).
- The error code `level_not_offered` is renamed to `not_offered`, with the field.

## Open points

None.

## Folds into

[map/pool-and-shared-machines.md](../map/pool-and-shared-machines.md), "Seats" and "Mechanism and shipped defaults".

## Sources

See the code citations above.
