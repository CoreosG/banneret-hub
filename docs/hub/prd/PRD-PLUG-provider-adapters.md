# PRD-PLUG: Integrations for the most popular agent providers

## Status

Approved PRD · 2026-12-01. Partly built. Claude Code, Codex, Cursor, OpenCode and Antigravity are
integrated.

## Current behaviour

- Claude, Codex, Cursor, OpenCode and Antigravity get Hub plugin and company source servers, own-copy
  protection, answer turns and activity reporting. Cursor company sessions load company tools through the Hub proxy
  and leave personal and project settings out of the session. Managed policy remains active.
- Activity facts report driver kinds. Usage facts continue to report the provider account.
- Cursor’s profile describes its native hooks. The embedded SDK has no per-session Hub hook
  registration, so the thread explains which approvals Cursor handles.
- The hook translator and the checker's "same verdict through the adapter" check cover the one
  shipped guard, the read-only turn.
- Memory (its reminders, and the provider files it links and matches), the own-copy check and agent setup sync
  take provider file paths from profiles (R5). Setup sync copies between Claude Code, Codex and Cursor, and compares the instruction files of all five providers with the
  shared `AGENTS.md`.
- When the Hub cannot look up a thread's workspace, company sources or company feature policy, the agent session
  gets a company's limits and none of the person's MCP servers ([plugins map](../map/plugins-and-capabilities.md)).
- A company lock or the person's own switch that turns plugins or provider integrations off applies when a
  session starts. While a company policy cannot be read, tool calls that change something are refused where no
  approval list holds them, and the refusal says the settings couldn't be read
  ([safety map](../map/safety.md)).
- A company thread says when its provider uses its own permission prompts and Hub guards apply only when it
  asks (R3). The line follows what the provider's session reports, so it shows for Antigravity; OpenCode reports
  that it enforces the policy itself.
- The [providers map](../map/providers.md) describes the shipped integration.

Still open: unloading a copy that Antigravity loads from its own config (R4); and a run of the OpenCode and
Antigravity integrations against the real agents.

## Agent decisions

- Agent decision, pending review: the registry is two lists, drivers in contracts and profiles in the plugin kit, kept in step by a test, so profile data stays out of the web app.
- Agent decision, pending review: OpenCode has no feature flag, because it is off until a person enables it and the new behaviour needs a Hub plugin, a company source or an ask.
- Agent decision, pending review: the Hub installs no provider hooks; the translator backs the checker, and each provider holds a read-only turn with its own permissions.
- Agent decision, pending review: on a server URL the person set, OpenCode gets no Hub servers, and a copy OpenCode 1.x cannot switch off is reported as still on while the chat starts.
- Agent decision, pending review: an OpenCode chat does not start if its config cannot be read or a copy cannot be disconnected, as with Codex.
- Agent decision, pending review: in a read-only turn OpenCode 2 asks for everything but reading, leaves saved grants out and keeps only the Hub's tool servers.
- Agent decision, pending review: memory reminders read every instruction file the profiles name, which adds CLAUDE.local.md and AGENTS.override.md.
- Agent decision, pending review: Antigravity has no feature flag, because it is off until a person enables it and the new behaviour needs a Hub plugin, a company source or a company workspace.
- Agent decision, pending review: a session cannot unload a server from Antigravity's own config, so the Hub refuses that copy's calls when agy asks and reports it as still on, instead of not starting the chat.
- Agent decision, pending review: an Antigravity company chat does not start if mcp_config.json cannot be read.
- Agent decision, pending review: when Antigravity's own config already uses the name co-<source>, the Hub's server is named co-<source>-hub.
- Agent decision, pending review: memory reminders read Antigravity's instruction files, and files under ~/.gemini count as Antigravity's own.
- Agent decision, pending review: in a company workspace Antigravity approvals are one call only, because agy would remember "Allow for this thread" into a read-only turn.
- Agent decision, pending review: a read-only turn on Antigravity asks before anything but reading, as the other providers do, and does not deny outright.
- Agent decision, pending review: the Antigravity profile leaves the project root, the load order and learned memory unknown, because the pages read do not say.
- Agent decision, pending review: when the company lookup fails, the chat starts with all of the person's MCP servers off, instead of not starting, because without the company's addresses no copy can be told apart.
- Agent decision, pending review: that includes a personal chat when the Hub cannot read the file that says whether it is personal.
- Agent decision, pending review: a thread whose owner cannot be told, such as one two workspaces claim, counts as company-owned for Antigravity approvals, as it already did for Cursor, but keeps the person's servers.
- Agent decision, pending review: a broken orchestrator file does not count as a failed lookup, because it says nothing about who owns a thread.
- Agent decision, pending review: every cause of an unreadable company feature policy counts as a failed lookup alike (unparsable, expired, refused, unverified, a member the Hub must identify again, a damaged saved join).
- Agent decision, pending review: while a company policy cannot be read, every tool call the company could have turned off is refused, because which ones it turned off is unknown; where an approval list exists the call asks first, as before.
- Agent decision, pending review: the runtime builds the one feature service and the routes use it, so everything that asks about a switch gets the saved answer, including the scheduled release of held messages.
- Agent decision, pending review: a settings change refused because the company policy cannot be read gives the same message as a refused tool call, also for a thread whose workspace is unknown and may be personal.
- Agent decision, pending review: setup sync skips an item for a provider whose profile leaves its path unknown, and never reads that as a deleted file; the three profiles it copies between name every path today.
- Agent decision, pending review: when the unknown path is one sync only reads for restrictions (Cursor's permission and managed hooks files, Claude's shared project settings), the changes that check guards are refused.
- Agent decision, pending review: setup sync copies nothing to OpenCode or Antigravity, because their profiles do not describe a server or hook format to write and another provider in the sync screens needs a design; only their instruction files are compared.
- Agent decision, pending review: the instruction comparison leaves out files meant to differ from the shared one (`.local.md`, `.override.md`) and fallback names.
- Agent decision, pending review: the Cursor profile takes its commands folder and its two CLI permission files from the Hub's earlier code, because the pages read do not name them.
- Agent decision, pending review: setup sync still uses each provider's usual home folder and does not follow `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, as before.
- Agent decision, pending review: R3's notice follows the session's `client-boundary` enforcement and not the profile's `cannotCarry`, because every shipped profile can carry the one shipped guard.
- Agent decision, pending review: the notice says Hub guards apply only when the provider asks, because the Hub still decides the calls Antigravity asks about.
- Agent decision, pending review: the notice shows only in a company thread, once the provider has a session, and cannot be dismissed.

## For the security review:

- Which files setup sync may read and write now comes from the built-in profile data. A profile change moves them; a test pins them for Claude Code, Codex and Cursor.
- agy asking before each MCP call and each write in its default mode is taken from its docs. No real run has shown it, and the refusal of a copy's calls and the read-only turn both depend on it.
- A copy in agy's own config is still loaded. A saved permission rule that allows it would run it without asking. Versions before 1.5.8 name no server in some requests.
- A project's own `.agents/hooks.json` and `.agents/mcp_config.json` load in a read-only turn.
- The Hub's server headers reach agy over ACP, like T3's own.
- A failed company lookup relies on Claude's `--strict-mcp-config` (or `managed-mcp.json`) to keep settings, plugin and connector servers out. No real run has shown it. Servers that Codex plugins add are not covered, and OpenCode 1.x on a shared server switches none off.
- Code under the routes used to get the feature service's default, with every feature on: session issuing ignored the person's plugin switches, and the scheduled release of held messages ignored switched-off features. The runtime builds the service now, and hands the enrolments its check as it starts.
- Reads are not refused while a company policy cannot be read, only calls that change something.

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
