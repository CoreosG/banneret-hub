# SAFE-01: The Hub shows the CLI's own permission choices; no extra gate

## Status

Approved decision · 2026-12-01

## Context

An earlier design let a central server relay prompts and permission answers to people's machines. A
security review found that a compromised server could then grant lasting authority on every paired machine.
The plan then limited answers to **Allow once** and **Deny**, and turned remote input off per device until
commands signed with a designated signing key existed. A later plan kept that direction and allowed Full access permission modes only behind
such signed commands and a per-device opt-in.

Banneret Hub replaced that design. Each person runs their own Hub. The relay has no input path and never
dials a machine.

## Decision

- Each person answers permission prompts in their own Hub, which offers the CLI's own choices.
- The Hub offers every permission mode T3 Code offers, Full access included. Full access is T3's default for new
  threads.
- There is no Hub-side command signature and no per-device opt-in for permission modes.
- A company that wants a cap sets it in the machine's managed policy (`limits.maxRuntimeMode`). A signed machine policy
  served by the relay is not built ([PRD-SAFE-signed-machine-policy](../prd/PRD-SAFE-signed-machine-policy.md)).
- Hub tool levels and exact-call approvals are separate. They govern calls through the Hub, not shell or files.

## Boundaries

- It does not cover answer turns. Those are forced read-only by a safety rule
  ([map/safety.md](../map/safety.md)).
- It does not cover remote access to a machine (T3 pairing, Tailscale, T3 Connect), which the managed policy's
  `limits.clients` and `limits.connect` govern.

## Rejected options and why

- **Allow once and Deny only:** needed only while a central server carried answers. It has no such path now.
- **Commands signed with a designated signing key, plus a per-device opt-in for Full access:** solves the same retired threat, adds a key
  ceremony to every machine, and would make the Hub stricter than the CLI it wraps.
- **Never offer Full access:** makes the Hub stricter than the CLI it wraps. A company that wants this sets
  `maxRuntimeMode`.

## Sources

docs/user/permission-modes.md:3-14; docs/user/managed-policy.md:97-99; relay-v1/README.md:1708-1721.
