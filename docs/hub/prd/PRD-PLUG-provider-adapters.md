# PRD-PLUG: Integrations for the most popular agent providers

## Status

Approved PRD · 2026-12-01. Partly built. Claude Code, Codex, Cursor and OpenCode are integrated;
Antigravity is not.

## Current behaviour

- Claude, Codex, Cursor and OpenCode get Hub plugin and company source servers, own-copy protection,
  answer turns and activity reporting. Cursor company sessions load company tools through the Hub proxy
  and leave personal and project settings out of the session. Managed policy remains active.
- Activity facts report driver kinds. Usage facts continue to report the provider account.
- Cursor’s profile describes its native hooks. The embedded SDK has no per-session Hub hook
  registration, so the thread explains which approvals Cursor handles.
- The hook translator and the checker's "same verdict through the adapter" check cover the one
  shipped guard, the read-only turn.
- Memory reminders and the own-copy check take provider file paths from profiles.
- The [providers map](../map/providers.md) describes the shipped integration.

Still open: the Antigravity integration (AC3, and AC4 for Antigravity); R3's notice in the thread for
OpenCode (needs a mockup); setup sync, which still names its own provider paths (R5); and a run of
the OpenCode integration against a real OpenCode.

## Agent decisions

- Agent decision, pending review: the registry is two lists, drivers in contracts and profiles in the plugin kit, kept in step by a test, so profile data stays out of the web app.
- Agent decision, pending review: OpenCode has no feature flag, because it is off until a person enables it and the new behaviour needs a Hub plugin, a company source or an ask.
- Agent decision, pending review: the Hub installs no provider hooks; the translator backs the checker, and each provider holds a read-only turn with its own permissions.
- Agent decision, pending review: on a server URL the person set, OpenCode gets no Hub servers, and a copy OpenCode 1.x cannot switch off is reported as still on while the chat starts.
- Agent decision, pending review: an OpenCode chat does not start if its config cannot be read or a copy cannot be disconnected, as with Codex.
- Agent decision, pending review: in a read-only turn OpenCode 2 asks for everything but reading, leaves saved grants out and keeps only the Hub's tool servers.
- Agent decision, pending review: memory reminders read every instruction file the profiles name, which adds CLAUDE.local.md and AGENTS.override.md.
- Agent decision, pending review: Antigravity is left to its own change.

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
