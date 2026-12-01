# PLUG-03: Agent provider support levels

**Status:** Pending approval.

## Context

The Hub must work with any agent provider the T3 base supports, not only Claude and Codex. Building and
maintaining hook translation for every provider is not affordable.

## Decision

- **Runs:** every built-in driver and any ACP agent can run a thread.
- **Integrated:** only the most popular providers get a full provider integration (profile, hook translation,
  company servers, own-copy guard, answer turns, activity facts). The list is Claude Code, Codex, Cursor, OpenCode
  and Antigravity (agent decision, pending approval). The integration requirements are in
  [PRD-PLUG-provider-adapters](../prd/PRD-PLUG-provider-adapters.md). Reason for these five: they were judged the
  most used coding agents; no usage data is cited.
- **Not integrated:** any other provider, wherever it is used, gets a notice listing what is missing and a
  suggested prompt the person can give their own agent to build the integration
  ([PRD-PLUG-unsupported-provider-notice](../prd/PRD-PLUG-unsupported-provider-notice.md)).
- The Hub reports and guards sessions from any supported provider; refusals stay in force for providers that
  are not integrated.

## Boundaries

Does not choose a person's model or provider. Memory behaviour of profiles is MEM's.

## Rejected options

- **Claude and Codex only:** against the any-provider rule.
- **Full integrations for every driver:** maintenance cost without users asking.
- **Integrate only on request:** leaves the most common agents unsupervised until someone asks.

## Sources

docs/banneret/provider-profiles.md; apps/server/src/provider/builtInDrivers.ts:33-45.
