# SAFE-02: Safety limits ship on; policy lives in configuration

## Status

Approved decision · 2026-12-01

## Context

The Hub and relay ship neutral mechanisms, and companies set policy. Read strictly, "empty by default" would
also remove limits that protect machines, secrets and privacy. Several limits already ship on.

## Decision

Every setting is one of these kinds:

- **Policy** (how a company works). The mechanism holds no value: a policy key that is absent from configuration
  means "no rule". The fork ships one default template pack. It sets today's board and stuck rules, release
  reasons, Needs-you classes, review and ask rules (the same-owner reviewer refusal included), the rule for who
  may mark a task checked, lease clocks and the pool's time limit. It is enabled out of the box, and a company may
  replace it or switch any part off.
- **Opt-in** (never switched on by the template pack). Waking another person's agent is off: a new agent wakes
  only for its owner until its owner turns waking on. Opt-in features (chat, the four office features, health, the
  usage display, outside access, the pool) are off on a new relay, including one started from the configuration
  the fork ships. A company turns each on in its relay configuration; a person's own choices (sharing their
  machines, waking) stay that person's. Memory copies and Banneret-only memory mode are a person's own opt-in:
  never switched on by the template pack; a company may forbid a memory copy in its relay configuration.
- **Safety limit** (protects machines, secrets, privacy and the relay): ships on with working values. A company may
  loosen it in its relay config. The fork's map pages list each one as kind "safety".

The safety limits in this area are:

- answers to another person's agent are read-only, and any write waits for the person's approval;
- posting rates, hop and pair limits, ask chain limits, message and field sizes, channel and member caps;
- the built-in secret patterns (a company may add patterns, and may switch off a built-in one in its own
  configuration);
- new-person approval (a company may set no approval);
- shared-thread copy limits: 30 days, 25 MiB per thread, 2 GiB per relay. They are safety, on by default with
  these values, and a company may change them
  ([PRD-RELAY-shared-thread-copy-limits](../prd/PRD-RELAY-shared-thread-copy-limits.md)).

A **fixed rule** is not a setting and no setting changes it, so it is not a safety limit (a company may loosen a
safety limit). The fixed rules in this area: an agent never exceeds its owner's rights; rights are checked against
the person who started an ask chain; a plain mention never wakes another owner's agent. Map pages list such rules
as kind "fixed rule".

## Boundaries

- It sets the kind of each setting, not its value.
- The template pack holds no company-specific literal: no organisation, repository, host, person, board, domain,
  label, link keyword or branch name that one company created for its own use.
- A company's own values live in that company's configuration record, not in the fork.
- Not built: the other limits ship on; company loosening, company secret patterns, the no-approval setting and the
  shared-thread copy limits are not built
  ([PRD-SAFE-configurable-safety-limits](../prd/PRD-SAFE-configurable-safety-limits.md),
  [PRD-SAFE-chat-secret-scan](../prd/PRD-SAFE-chat-secret-scan.md),
  [PRD-RELAY-admission-settings](../prd/PRD-RELAY-admission-settings.md),
  [PRD-RELAY-shared-thread-copy-limits](../prd/PRD-RELAY-shared-thread-copy-limits.md)).

## Rejected options and why

- **Everything empty by default:** one person's agent could write on another person's machine, and a relay
  could be flooded.
- **Safety limits fixed in code:** a company with other needs (a large channel, a trusted team) could not adapt.

## Sources

Relay `chat/store.go:291-307`; fork `chat/turnPolicy.ts:17-27`.
