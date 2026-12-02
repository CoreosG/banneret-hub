# PRD-PLUG: Integrations for the most popular agent providers

## Status

Approved PRD · 2026-12-01. Partly built. Cursor has a profile and Solo plugins.

## Current behaviour

- Eleven agent drivers can run a thread [apps/server/src/provider/builtInDrivers.ts:33-45].
- The Hub's supervision features reach only Claude and Codex:
  - company source servers [apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts:2930; apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts:1734];
  - the own-copy guard [apps/server/src/banneret/sources/ownCopyGuards.ts:165-169];
  - answer turns for asks and reviews; any other driver ends the ask with `provider_supervision_unavailable` [apps/server/src/banneret/chat/Deliveries.ts:148-150];
  - activity facts to the relay; `ActivityFact.provider` is the closed enum `claude | codex` and other sessions are not reported [docs/banneret/relay-v1/openapi.yaml:6269; apps/server/src/banneret/relay/Facts.ts:217-218, 289-292];
- Profiles exist for `claudeAgent`, `codex` and `cursor` [packages/banneret-plugin-kit/src/providerProfile/builtIn.ts].
- Cursor sessions in Solo workspaces use the Hub proxy for installed plugins.
- There is no hook translation: profiles hold hook maps, but no guard runs through them [docs/banneret/provider-profiles.md:112-115].
- Instruction and memory files are read from fixed `~/.claude` and `~/.codex` paths, not from profiles [apps/server/src/banneret/memory/providerRules.ts:8-31] (MEM area).

## Requirements

R1. **Supported providers.** The fork ships a full provider integration (profile, hook translation, company
servers, own-copy guard, answer turns, activity facts) only for the most popular agent providers (see
PLUG-03): Claude Code
(driver `claudeAgent`), Codex (`codex`), Cursor (`cursor`), OpenCode (`opencode`) and Antigravity
(`antigravity`) [apps/server/src/provider/Drivers/AntigravityDriver.ts:86; packages/provider-cursor/src/server/driver.ts:47]. Every other
driver is "not integrated" and gets [the notice](../map/providers.md#unsupported-provider-notice).

R2. **Integration registry.** One registry lists the supported providers. Each entry holds the provider's built-in
profile and its hook translation. Adding a provider is one profile file plus one registry entry, checked by the
profile checker.

R3. **Hook translation.** A Hub guard is written once against shared event, tool and input names. The
registry translates it into each supported provider's hook model using the profile's maps. Where a profile lists
a shared event in `cannotCarry`, the Hub uses the provider's native permission flow instead and says so in the
thread. The checker's skipped "same verdict through the adapter" check (the checker's own name) becomes a real check.

R4. **Same Hub features for every supported provider.** For each R1 provider: plugin and company source
servers are added to its sessions; a person's own copy of a company server is turned off; it can take answer
turns; its sessions are reported to the relay. `ActivityFact.provider` becomes an open token (the driver kind),
with known values documented.

R5. **Paths come from profiles.** Every Hub feature that reads a provider's instruction, memory, skills or MCP
files takes the paths from that provider's profile, never from fixed home-folder names.

## Acceptance criteria

1. A thread on Cursor in a company workspace lists the `co-<source>` server's tools and can call them under the
   same tool levels and approvals as a Codex thread.
2. An ask delivered to an OpenCode agent starts an answer turn; it does not end with `provider_supervision_unavailable`.
3. The relay receives an activity fact with `provider: "antigravity"` for a running Antigravity session.
4. For each R1 provider the profile checker passes `shape`, `instructions` and `hooks: maps`, and the "same
   verdict through the adapter" check passes for the shipped guards.
5. A person with a Cursor-level copy of a company server finds it turned off in Hub chats and sees the Company
   servers card.

## Mechanism vs default

Mechanism: registry, hook translation, profile-driven paths. The list of supported providers is the five in R1.

## Out of scope

Integrations for any other provider (they get the notice); a Gemini CLI driver (none exists in the fork).

## Settled points

1. A provider whose hooks cannot block a call (per its profile) may be "supported" with native permission prompts
   only. The thread shows that limit.

## Open points

None.

## Folds into

`map/providers.md`.

## Sources

docs/banneret/provider-profiles.md:112-115; apps/server/src/provider/builtInDrivers.ts:33-45.
