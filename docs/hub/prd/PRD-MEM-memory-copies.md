# PRD-MEM: Memory copies on the relay and on any Git remote

## Status

Approved PRD · 2026-12-01. Partly built.

## Current behaviour

The [local Personal memory layer](../map/memory.md#personal) is available without a relay, login or
copy. The local store also works independently of recovery-phrase encryption for copies (#182).

- Only a Git copy exists. Its URL must be `https://github.com/...`, and the repository must be private and owned
  by the signed-in login, checked through the GitHub API [apps/server/src/banneret/memory/gitCopy.ts:64-114].
- There is no copy on the relay. The contract does not define one.
- The company permission is read from `memory.personalRepo` in capabilities, which the contract does not
  define [apps/server/src/banneret/memory/gitCopy.ts:52-62].

## Requirements

- R1. **Relay copy.** A person may opt in to keep a copy of their private notes on the company relay. Off by
  default. Offered only when the relay advertises it under `memory`.
- R2. Each switch says the copy is unencrypted.
- R3. **Any Git remote.** A non-GitHub remote is accepted only when its provider plugin offers a "repository is
  private" check, or after the person confirms "this remote is private" in an explicit step with a warning.
  The GitHub check stays as the GitHub adapter's check.
- R4. The contract defines `memory.personalRepo` and the relay copy flag in capabilities.

## Acceptance criteria

1. A relay without the flag shows no relay-copy option.
2. With the option on, a note confirmed on machine A appears on machine B of the same person after sync.
3. A GitLab remote without a plugin check asks for explicit confirmation before the first push.
4. A public GitHub repository is still refused.

## Mechanism vs default

Both copies are mechanisms and each is a person's opt-in: a person turns it on for themselves; a company may
forbid it in its relay configuration (the Git copy through `memory.personalRepo`; the relay copy is offered only
when the relay advertises it). The shipped default template pack never turns either on. The privacy check is a
safety limit.

## Out of scope

Encryption with a recovery phrase; persona memory.

## Settled points

- The relay copy handles conflicts by reusing the Git copy's per-note baseline and proposals.

## Open points

None.

## Folds into

[map/memory-copies-and-knowledge.md](../map/memory-copies-and-knowledge.md).
