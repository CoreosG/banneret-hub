# PRD-MEM: Memory copies on the relay and on any Git remote

## Status

Approved PRD · 2026-12-01. Built: R1 to R4.

- Agent decision, pending review: only HTTPS and SSH addresses are accepted, and `github.com` over SSH is refused so the GitHub check cannot be skipped.
- Agent decision, pending review: in a company workspace with no plugin answer, the person's confirmation is enough for a non-GitHub remote; the company's switch stays `memory.personalRepo`.
- Agent decision, pending review: the plugin check is the optional repository access tool `repoaccess_is_private`. A "not private" answer refuses the remote even after a confirmation. A Solo workspace has no such plugin.
- Agent decision, pending review: the confirmation uses the app's existing confirm dialog and is kept per exact address.
- Agent decision, pending review: no separate feature flag; nothing changes until a person saves a non-GitHub address and confirms it.
- Agent decision, pending review: a Git copy interrupted by a restart resumes when its project next opens memory, not at server start, because a sync needs that thread's workspace and login.

## Current behaviour

The [local Personal memory layer](../map/memory.md#personal) is available without a relay, login or
copy. The local store also works independently of recovery-phrase encryption for copies (#182).

- The relay copy is built: see the [map](../map/memory-copies-and-knowledge.md#relay-copy).
- The Git copy takes any HTTPS or SSH remote: see the [map](../map/memory-copies-and-knowledge.md#git-copy).
  A GitHub repository is checked through the GitHub API; any other by the company's repository access plugin,
  or by the person's confirmation when it gives no answer.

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
