# Plugins and capabilities

**Status:** Approved · 2026-12-01

> Reflects fork `3435387e59` and relay `ce6ec4346`. Map = shipped and approved.

## What it is

A company workspace is made of nine **capabilities**: tasks, skills, memory, chat, search, health, changes,
identity and repoAccess. Each capability has exactly one **capability owner**: built-in (config value `banneret`), a company's own server
(`external`, naming a **source**), or `off`. A relay may publish the owners in its capabilities document
[docs/banneret/relay-v1/README.md:1973-2010]. Banneret Hub reads them, offers built-in tools for built-in capabilities and connects to sources for external
capabilities using each person's own sign-in. The reference relay publishes configured owners and
sources, including source checks. The fake relay also serves owners and can change them during a test.
[relay internal/hub/enrolment/machines.go:254-258; relay cmd/hub/main.go:400;
packages/banneret-relay-fake/src/fake.ts]

A **plugin** is a separate MCP server plus a JSON manifest. Anyone can write one, in any language. The Hub never
loads plugin code. The fork ships a plugin kit, a conformance checker and a public template repository. In a
Solo workspace (no relay), a person adds plugins by URL. In a company workspace whose relay names plugin
sources, every thread gets one `co-<source>` MCP server per source.

Agents reach tools through Banneret Hub on their own machine.

## Parts

| Part                                    | Where                                                                                                                          | What it does                                                                                                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Capability owners and sources, contract | relay contract `README.md` "Capability owners and plugin sources"; `openapi.yaml`; `examples/capabilities-external.json`       | Shape of `owners` and `sources` in the joined machine's capabilities response [docs/banneret/relay-v1/README.md:1973-2010]                                                     |
| Owner parsing                           | web/server shared contracts `packages/contracts/src/banneretCapabilityOwners.ts`                                               | Reads `owners`/`sources` into "owned elsewhere" records; maps Banneret tool names to capabilities [packages/contracts/src/banneretCapabilityOwners.ts:50-129]                  |
| Saved owners                            | app server `apps/server/src/banneret/sources/ownership.ts`                                                                     | Saves the last owners per relay in `capability-owners/<relay hash>.json` [apps/server/src/banneret/sources/ownership.ts:108-115]                                               |
| Thread sources                          | app server `sources/ThreadSources.ts`, `sources/proxyGate.ts`, `sources/filters.ts`                                            | One `co-<source>` server per thread and source; per-thread connection state; tool filtering [apps/server/src/banneret/sources/ThreadSources.ts]                                |
| Sign-ins to company sources             | app server `sources/oauth.ts`, `sources/tokens.ts`, `sources/signInHandlers.ts`; web `apps/web/src/banneret/SourceSignIns.tsx` | MCP OAuth client, bearer tokens, refresh, sign-out [docs/banneret/agents.md:160-224]                                                                                           |
| Own-copy guard                          | app server `sources/ownCopies.ts`, `sources/ownCopyGuards.ts`                                                                  | Turns off a person's own copy of a company server in integrated providers' sessions [apps/server/src/banneret/sources/ownCopyGuards.ts:1-2]                                    |
| Plugin proxy                            | app server `apps/server/src/banneret/plugins/proxy.ts`, `transport.ts`, `catalog.ts`                                           | Route `/banneret/plugins/:source` that forwards MCP calls with levels and approvals [apps/server/src/banneret/plugins/proxy.ts:212]                                            |
| Solo plugins                            | app server `plugins/registry.ts`; web `apps/web/src/banneret/SoloPlugins.tsx`                                                  | Add, list and remove plugins for a Solo workspace [apps/server/src/banneret/plugins/registry.ts:105-151]                                                                       |
| Thread MCP server list                  | app server `plugins/session.ts`                                                                                                | Adds plugin and source servers to integrated providers' session config [apps/server/src/banneret/plugins/session.ts:61-101]                                                    |
| Plugin kit                              | `packages/banneret-plugin-kit` (`private` workspace package)                                                                   | Zod schemas for the manifest and the 26 tools, tools of each capability, a fake Hub, provider profiles [packages/banneret-plugin-kit/src/index.ts, company.ts; package.json:3] |
| Conformance checker                     | `packages/banneret-plugin-kit/checker/*.mjs`; release asset `banneret-plugin-check.mjs`                                        | Runs a plugin through discovery, reads, errors, claims, idempotency [docs/banneret/plugins.md:176-189]                                                                         |
| Template repository                     | public repo `CoreosG/banneret-plugin-template`                                                                                 | Runnable TypeScript server with task, skills and memory providers; `examples/linear-tasks`, `examples/markdown-memory` [docs/banneret/plugins.md:7]                            |
| Relay source check                      | relay contract; web `apps/web/src/banneret/SourceSignIns.tsx` shows the published result                                       | The relay checks each source's tools; the Hub shows the last result. See Behaviour                                                                                             |

Tool levels, exact-call approvals and Pause are SAFE's: see [safety](safety.md). Memory and skill layers are
MEM's: see [memory](memory.md) and [skills and instructions](skills-and-instructions.md). Take and Release
semantics are TASK's: see [tasks and leases](tasks-and-leases.md).

## Behaviour

### The nine capabilities and their owners

| Capability   | Built-in means                                                                                       | `external` means                                                                                 | `off` means                  |
| ------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------- |
| `tasks`      | Board, task and lease tools, task prompts, hand-offs, built-in Take and Release (`leases: banneret`) | The source's `tasks_*` tools; Take and Release call the source (`leases: provider`)              | No board, no task tools      |
| `skills`     | `banneret_skills_*` tools, `skill://` resources, default and company skills                          | The source's `skills_list`, `skills_get`                                                         | No skill tools               |
| `memory`     | `banneret_memory_*` tools, memory index, reminders, weekly review                                    | The source's five memory tools                                                                   | No memory tools              |
| `chat`       | Chat tools, channels, DMs, agent deliveries                                                          | Hub hides chat tools (the reference relay switches off chat)                                     | Same as external             |
| `search`     | `banneret_kb_search`                                                                                 | The source's `search_query`                                                                      | No search tool               |
| `health`     | Health tiles                                                                                         | A source may still send alarms to the relay                                                      | No health tiles              |
| `changes`    | The relay's built-in change-request adapter: linked change requests, checks and approval facts       | The source's `changes_*` tools, through its `co-<source>` server; the Hub has no tool of its own | The relay hides the sections |
| `identity`   | The relay's built-in directory adapter: members and second-factor state                              | The source's `identity_*` tools (directory operations only), through its `co-<source>` server    | Contract allows off          |
| `repoAccess` | The relay's built-in repository-access adapter: the repository list and who may read which           | The source's `repoaccess_*` tools, through its `co-<source>` server                              | The relay hides the sections |

Sources: [docs/banneret/agents.md:40-47; docs/banneret/relay-v1/README.md:1978-1994; apps/server/src/banneret/sources/filters.ts].

Rules for assigning owners and filtering tools

- A relay that publishes no `owners` changes nothing: the Hub offers everything built-in [docs/banneret/relay-v1/README.md:1975; packages/contracts/src/banneretCapabilityOwners.ts:100-103].
- An `external` owner must name a source whose `provides` includes the capability [docs/banneret/relay-v1/README.md:1979-1980; relay internal/hub/contract/relay-v1/sources.go:84-88].
- The reference relay omits plugin sources from outside collaborators’ capabilities.
  It reports externally owned capabilities as `off` for those callers and omits their tools, including the
  provider lease tools. Admission determines visibility. This is an agent decision to keep company source
  addresses and tool shapes within the organization.
  [relay internal/hub/enrolment/machines.go, relay internal/hub/enrolment/agent_tools.go]
- An owner value the Hub cannot read, or an external owner with an invalid source id, counts as `off` [packages/contracts/src/banneretCapabilityOwners.ts:110-114].
- External tasks must say `leases: provider`. Without it the Hub offers no Take or Release and says why [packages/contracts/src/banneretCapabilityOwners.ts:123-125; docs/banneret/agents.md:242-243].
- The reference relay sends `capability` on an `mcpTools` entry when the name identifies an owner or the company assigns a capability to a tool with a neutral name. For example, `banneret_board` carries `tasks`. A company can assign `deploy_status` to `search`. The relay rejects a setting that contradicts the name [relay internal/hub/config/config.go `MCPTools`, internal/hub/enrolment/agent_tools.go `capabilityTools`, internal/hub/enrolment/owners_test.go `TestCapabilitiesSendEachToolsCapability`].
- The Hub and fake relay use the field when present. The Hub hides a tool if the field is invalid or disagrees with the name [apps/server/src/banneret/relay/RelayFeed.ts `mcpToolsOf`]. When a relay omits the field, relay v1 requires the Hub to infer the capability from the name. A tool with neither a field nor a matching name has no capability owner [docs/banneret/relay-v1/openapi.yaml `McpTool`, packages/contracts/src/banneretCapabilityOwners.ts `mcpToolCapability`, `capabilityContradictsName`, packages/banneret-relay-fake/src/spec.ts `offersOwnedTool`].
- An external owner normally hides Banneret’s corresponding tools. A task provider that supports leases can still use the common task and lease tools. The Hub also checks the person's permissions and only offers tools it implements [apps/server/src/banneret/agents/AgentRelays.ts `offeredTools`].
  The Hub recognizes the following names [packages/contracts/src/banneretCapabilityOwners.ts `toolCapability`].

  | Name                                                                                       | Capability |
  | ------------------------------------------------------------------------------------------ | ---------- |
  | `banneret_board`, `banneret_task`, `banneret_lease_*`                                      | tasks      |
  | `banneret_chat_*`, `banneret_agent_ask`, `banneret_agent_answer`, `banneret_handoff_offer` | chat       |
  | `banneret_memory_*`                                                                        | memory     |
  | `banneret_skills_*`, `skill://*`                                                           | skills     |
  | `banneret_kb_search`                                                                       | search     |
  | `banneret_changes_*`                                                                       | changes    |
  | `banneret_identity_*`                                                                      | identity   |
  | `banneret_repoaccess_*`                                                                    | repoAccess |

- The capability in a tool name is lower case, so the `repoAccess` tools are `repoaccess_*`. The Hub reads the capability in a source's tool name without regard to case [apps/server/src/banneret/sources/filters.ts]; it reads the tools of its own toolkit by their lower-case names.
- `banneret_needs` and `banneret_team` are relay views. They follow no owner unless the relay assigns one [docs/banneret/agents.md:49].
- A joined company thread always has `banneret://join`. It names each owner and the `co-<source>` server to use [docs/banneret/agents.md:49-51; apps/server/src/banneret/agents/join.ts:57-99].
- The built-in memory and skills switches under Settings → Chat do not hide a company's memory or skills [docs/banneret/agents.md:90-91].

### Managed workspace plugins

The enrolled capability response can carry a member-specific catalog. A tool grant is valid only
after a current, checked response for that enrollment. The proxy checks its revision again on use
and approval. Additive tools require an exact allowlist. An external view and an independently
hosted health observer confer no tool rights. Default has its own local registration target,
separate from all named Solo registrations. See [company integrations](../../banneret/plugins.md#company-integrations)
and [the relay contract](../../banneret/relay-v1/README.md#workspace-plugins).

### Saved owners (per relay, persistent file)

The Hub saves the owners and the sources they name, with each source's last check, in
`banneret/capability-owners/<hash of relay origin>.json` in its state folder. The file holds no secret [docs/banneret/agents.md:53-56; apps/server/src/banneret/sources/ownership.ts:20-40].

| State                     | Event                               | Next state                  | What the Hub offers                                         |
| ------------------------- | ----------------------------------- | --------------------------- | ----------------------------------------------------------- |
| Not read                  | Capabilities read, with `owners`    | Owners known, file written  | Only what is built-in                                       |
| Not read                  | Capabilities read, without `owners` | No owners, nothing saved    | Everything                                                  |
| Not read                  | Read fails                          | Not read                    | Relay tools hidden; local memory, skills and search stay on |
| Owners known or no owners | Capabilities read again             | From the new document       | Running threads list tools again                            |
| Owners known or no owners | Read fails                          | Unchanged                   | Unchanged                                                   |
| Owners known              | Hub restarts                        | Owners known, from the file | Only what is built-in; relay tools wait for the relay       |
| No owners                 | Hub restarts                        | Not read                    | As Not read                                                 |
| Any                       | Machine leaves or is revoked        | Not read, file removed      | As Not read                                                 |
| Any                       | Machine joins under a new id        | Not read, old file removed  | As Not read                                                 |

A damaged file counts as no file [docs/banneret/agents.md:58-70]. Before the file changes, the Hub signs the
person out of every source the new owners no longer name, or name at another address. A stop between the two
steps leaves a sign-out, never a hidden token [apps/server/src/banneret/sources/ownership.ts:130-161].

### A company source in a thread (per thread and source, in memory)

Each company thread gets one MCP server named `co-<source>` per source that owns something there. Shared and
linked threads get none [docs/banneret/agents.md:72-76; apps/server/src/banneret/plugins/session.ts:30-31].

| State                   | Event                                                 | Next state              |
| ----------------------- | ----------------------------------------------------- | ----------------------- |
| None                    | A request in a thread whose source owns something     | Configured              |
| Configured              | Sign-in present, or none needed                       | Connecting              |
| Configured              | Sign-in needed and missing, expired or refused        | Sign-in needed          |
| Configured              | Token ended and the sign-in service does not answer   | Failed (`unreachable`)  |
| Connecting or connected | Sign-out, or the sign-in goes away                    | Sign-in needed, at once |
| Connecting              | Tools listed                                          | Connected               |
| Connecting or connected | Server answers 401, or 403 to the first handshake     | Sign-in needed          |
| Connecting              | Unreachable, or more than 10 seconds                  | Failed (`unreachable`)  |
| Any                     | New turn, or new address or owner list for the source | Configured              |
| Any                     | Source owns nothing here any more                     | Gone                    |
| Any                     | Hub restarts                                          | None                    |

Sources: [docs/banneret/agents.md:100-119; apps/server/src/banneret/sources/ThreadSources.ts;
apps/server/src/banneret/sources/proxyGate.ts:25]. In Sign-in needed and Failed the Hub does not contact the
server again in that turn. It never falls back to a built-in tool [docs/banneret/agents.md:117-119].

Messages an agent receives:

| State                       | Message                                                                                                                                   |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in needed, auth `none` | "`<title>` did not accept this machine on your company network. Tell your person."                                                        |
| Sign-in needed, other auth  | "`<title>` needs your person to sign in. … under Settings, Chat, Company servers. Try again in your next turn. …"                         |
| Failed                      | "`<title>` is unavailable in this chat (`<reason>`). A new chat tries again. Tell your person, and do not use another tool in its place." |

Source: [apps/server/src/banneret/sources/ThreadSources.ts].

**Required tools per owned capability** (with the source's prefix): tasks `tasks_list_boards`,
`tasks_list_tasks`, `tasks_read`, `tasks_claim`, `tasks_release`; skills `skills_list`, `skills_get`; memory
`banneret_memory_search`, `_read`, `_use`, `_propose`, `_flag`; search `search_query`; changes
`changes_list_for_task`, `changes_read`, `changes_checks`, `changes_approval`, `changes_approvers`,
`changes_request_review`; identity `identity_list_members`, `identity_is_member`, `identity_second_factor`;
repoAccess `repoaccess_list`, `repoaccess_can_read`; chat and health none. `repoaccess_is_private`,
`repoaccess_grant` and `repoaccess_revoke` are optional. These are the names the relay's source check looks for
[apps/server/src/banneret/sources/filters.ts; docs/banneret/relay-v1/README.md:2052-2057].

**Tool filtering.** A tool is named `<prefix><capability>_<verb>`. The capability part is read without regard
to case, and the Hub calls each tool by the exact name the source listed. A tool of a capability the source does
not own here is hidden. A tool of no capability passes through. No agent ever sees a tool whose name contains
`memory_person_` or ends in `tasks_release_delegated`: both are a person's own action
[apps/server/src/banneret/sources/filters.ts].

**A capability that lacks a required tool** is hidden on its own, at each listing; the rest of the source stays
usable. An agent that calls one of its tools gets "`<title>` does not offer `<names>`, so its `<capability>`
tools are off in this chat. Tell your person, and do not use another tool in their place." Take and Release
through a source stop only when its tasks capability lacks a tool [apps/server/src/banneret/sources/proxyGate.ts;
apps/server/src/banneret/sources/sourceClient.ts].

**Contract writes.** `tasks_claim`, `tasks_release`, `changes_request_review`, `repoaccess_grant` and
`repoaccess_revoke` are always writes: the Hub sets `readOnlyHint: false` on them whatever the source says, so
they need write access and approval [apps/server/src/banneret/sources/proxyGate.ts].

### A person's own copy of a company server

A person's Claude, Codex, Cursor, OpenCode or Antigravity settings may list the same company server. Hub tool levels and approvals would not
cover that copy, so a chat on one of those providers in the Hub turns it off for its own session. The Hub only reads the
person's settings and never changes them [docs/banneret/agents.md:121-127].

A server counts as a copy when its address equals the source's address (ignoring query, trailing slash and host
case), when it is a command with that address as an argument, or when it is named `co-<source>`
[docs/banneret/agents.md:128-134].

| Agent       | How the copy is turned off                                                                                                                                                                                                                                                                |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex       | The Hub asks Codex which servers it loads at each start, resume and fork, and sets `enabled = false` for that session. If Codex cannot answer, the thread does not start. A Hub server that collides with a Codex server named `co-<source>` is renamed `co-<source>-hub`, then numbered. |
| Claude      | The session's settings deny the company address (`deniedMcpServers`). The Hub reads `.claude.json` and the folder's `.mcp.json` for the card.                                                                                                                                             |
| Cursor      | The SDK leaves out personal, project and plugin settings when the workspace is Enterprise or ownership cannot be resolved. Managed settings remain active. The Hub reads the MCP files named in Cursor’s profile for the card.                                                            |
| OpenCode    | The Hub reads OpenCode's config and the T3 settings, disconnects the copy (1.x) or denies its tools for the session (OpenCode 2). If the config cannot be read, the chat does not start. OpenCode 1.x on a server URL the person set leaves the copy on and says so.                      |
| Antigravity | The Hub leaves a copy in T3's settings out. One in `mcp_config.json` or a plugin stays on and is reported so; the Hub refuses its calls when `agy` asks. If the config cannot be read, the chat does not start.                                                                           |

**When the lookup fails.** If the Hub cannot read who owns a thread, the company's saved sources, or the
company's feature policy (it does not parse or verify, or the saved join is damaged), the new agent session gets
a company's limits and the error is logged once. Turning plugins or provider integrations off, by a readable
company policy or by the person's own switch for the workspace, is not a failure: the session gets none of the
servers that switch covers, and the person's own MCP servers stay on [apps/server/src/banneret/Features.ts;
apps/server/src/orchestration-v2/runtimeLayer.ts]. After a failed lookup no copy can be told apart, so all of the
person's MCP servers are off in Claude, Codex and OpenCode. Antigravity leaves out the ones in T3's settings and
refuses calls to the ones in its own, and offers no "Allow for this thread". Cursor runs as in an Enterprise
workspace. Codex does not start if it has a server it cannot switch off (a dot or `=` in its name). OpenCode 1.x
on a server URL the person set cannot switch any off. The next agent session looks again
[apps/server/src/banneret/plugins/session.ts; apps/server/src/banneret/sources/ownCopyGuards.ts].

Sources: [docs/banneret/agents.md:136-147; apps/server/src/banneret/sources/ownCopyGuards.ts].
Other agent providers are not checked [docs/banneret/agents.md:147]. A **Company servers** card shows what the
latest session did. Card states are in memory only [docs/banneret/agents.md:149-158].

### Signing in to a company source

The relay names one auth kind per source. Each person signs in on their own machine
[docs/banneret/agents.md:160-176].

| Auth kind           | What the person does                                            | What the server must do                                                                                                                                                                                                                                 |
| ------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `oauth`             | Sign in in the browser                                          | MCP authorization: 401 with `WWW-Authenticate: Bearer resource_metadata=…`, protected-resource and authorization-server metadata, dynamic client registration, PKCE `S256`, loopback redirect `http://127.0.0.1:<port>/banneret/sources/oauth/callback` |
| `bearer_per_person` | Paste a personal token; the Hub checks it with one `initialize` | Answer 401 or 403 for a bad token                                                                                                                                                                                                                       |
| … `issuer: relay`   | Nothing; the Hub gets the token from the relay                  | Ask the relay's introspect route about each token; 401 a missing or inactive one, refuse when the relay is silent, cache `active: true` for 60 s at most                                                                                                |
| `none`              | Nothing                                                         | Know the caller from the company network                                                                                                                                                                                                                |

Sources: [docs/banneret/plugins.md; docs/banneret/agents.md; docs/banneret/relay-v1/README.md, "Relay-issued source tokens"].

An agent's shell is on the company network too, so a `none` server can be called around the Hub. The company
cannot limit the thread's permission mode to prevent it
([SAFE-05](../decisions/SAFE-05-companies-dont-control-permission-mode.md)). With a per-person sign-in the server
refuses a bare call: the Hub never gives an agent the token.

**Relay-issued tokens** (`auth.issuer: relay`, only with `bearer_per_person`, absent by default). The Hub asks
the relay with a signed machine call (`POST /relay/v1/sources/{id}/token`, body `{}`) when it has no token,
including when it lists sign-ins, and again when less than 7 days of the 30 are left. It checks a new token with
`initialize`. A 401 from the source gets one new token and one resend. Sign out keeps a signed-out record, so
only the person's **Sign in** gets another, and sends the `DELETE`. `forbidden` and `feature_unavailable` on a
`POST` show the relay's message on that card, and the relay connection stays healthy; `not_found` re-reads
capabilities
[apps/server/src/banneret/sources/tokens.ts; apps/server/src/banneret/relay/Enrolment.ts].

A sign-out the relay has not confirmed (`revokePending` on that record):

| From      | Event                                                        | To        |
| --------- | ------------------------------------------------------------ | --------- |
| None      | **Sign out**                                                 | Owed      |
| Owed      | `204`, or `404 not_found`, to the `DELETE`                   | Confirmed |
| Owed      | 403 to the `DELETE`: the card shows why                      | Refused   |
| Owed      | Any other answer, or none                                    | Owed      |
| Owed      | The relay answers the machine and the wait is over           | `DELETE`  |
| Owed      | The relay answers the machine and the token has expired      | Confirmed |
| Owed      | **Sign in**: the `DELETE`, then a `POST` that gives a token  | None      |
| Owed      | **Sign in**, and the relay gives no token                    | Owed      |
| Owed      | New address, source dropped, leaving the relay, or a restart | Owed      |
| Confirmed | New address, source dropped, or leaving the relay            | None      |
| Refused   | New address, source dropped, or leaving the relay            | None      |

The wait is `Retry-After`, or 30 seconds doubling to 30 minutes, kept in memory. The relay feed retries after a
healthy answer, from a saved list of owed sources, so a dropped source is retried too
[apps/server/src/banneret/sources/tokens.ts; apps/server/src/banneret/relay/RelayFeed.ts].

Limit: the Hub's secrets are files the person's own OS user can read, the machine key included. A Full access
shell can no longer just call the server, but an agent that deliberately reads those files can take the token or
get its own. Rollout: Hubs update, then servers enforce introspection, then the relay's `hub.json` switches the
source to `issuer: relay` (#601, #602).

Rules for where a sign-in goes:

- It is saved only in the Hub's secret store on that machine [docs/banneret/agents.md:180].
- Agents never get it. They call the Hub with the thread token; the Hub adds the sign-in on the way out [docs/banneret/agents.md:181-183].
- It goes only to the source's address or its sign-in service, over HTTPS, a private network or a `.ts.net` name. It never goes to the relay's own address [apps/server/src/banneret/sources/addresses.ts:13-37].
- The Hub never asks for the `memory.person` scope for a thread's calls [docs/banneret/plugins.md:86-87].

Saved sign-in per relay and source (persistent):

| Saved state                  | Event                                                                        | Next state |
| ---------------------------- | ---------------------------------------------------------------------------- | ---------- |
| Signed out, Expired, Refused | Sign-in finishes, or the server takes the token                              | Signed in  |
| Signed out, Expired, Refused | Registration, consent or token refused                                       | Refused    |
| Signed in                    | A refresh works, a new attempt is refused, or the sign-in service is silent  | Signed in  |
| Signed in                    | Refresh refused, or token ends with nothing to renew                         | Expired    |
| Signed in                    | Server answers 401 (no retry, no refresh; relay-issued: one new token first) | Expired    |
| Signed in                    | Server answers 403 to the first handshake                                    | Refused    |
| Signed in                    | Server answers 403 to one call                                               | Signed in  |
| Any                          | Sign out, new address, source dropped, or leaving the relay                  | Signed out |
| Any                          | Hub restarts                                                                 | Unchanged  |

Expired and Refused delete the tokens. An answer about a replaced token changes nothing
[docs/banneret/agents.md:196-213]. A relay-issued record has three differences: no record means the Hub gets a
token; Signed out is kept as a record; and the relay's `forbidden` makes it Refused, `feature_unavailable`
Signed out. A pasted token is no sign-in on such a source.

Timers: refresh about a minute before expiry, one at a time, 5-second wait; 30-second quiet period after a
silent sign-in service (in memory); an OAuth attempt lives 10 minutes; each OAuth step times out after 10
seconds [docs/banneret/agents.md:188-192, 217-224; apps/server/src/banneret/sources/tokens.ts:218-219;
apps/server/src/banneret/sources/oauth.ts:37-38].

### Relay source check

The relay checks each source's tools and publishes the last result as the source's `check`, with the states
`unchecked`, `checking`, `ok`, `shape_missing`, `degraded`, `auth_failed`, `reachable` and `down`
[docs/banneret/relay-v1/README.md:2070-2084]. A changed result changes `capabilitiesVersion`, so the Hub reads it
with the next capabilities read. The reference relay checks at startup and every `sourceCheckSeconds`
afterward (900 seconds by default). It persists the last result for the source's configuration.
The fake relay publishes the configured check or `unchecked`.
[relay internal/hub/source/check/check.go:91-189; relay internal/hub/config/config.go:352;
packages/banneret-relay-fake/src/fake.ts]

The reference relay connects directly to HTTPS sources and refuses loopback and link-local addresses at each
connection attempt, after name resolution. A refused destination gives `down`. The relay reads a reader token
only if its file grants neither group nor world read access. An unreadable or shared token file gives
`auth_failed` before the relay sends a request.
[relay internal/hub/source/check/transport.go, relay internal/hub/source/check/check.go]

The Hub keeps the state, the check time and, for `shape_missing`, which capabilities lack required tools. A
check it cannot read (an unknown state) is left out; the source stays usable
[apps/server/src/banneret/sources/ownership.ts]. Under **Settings → Chat → Company servers on <machine>**, each
server's card has one line under its description, "Company check: …", with the time of the check, except while
it is checking [apps/web/src/banneret/SourceSignIns.tsx]:

| State           | The card says                                                  | Tone    |
| --------------- | -------------------------------------------------------------- | ------- |
| `unchecked`     | not checked yet                                                | muted   |
| `checking`      | checking now                                                   | muted   |
| `ok`            | working                                                        | muted   |
| `shape_missing` | some `<capabilities>` tools are missing (capabilities by name) | warning |
| `degraded`      | slow to answer                                                 | warning |
| `auth_failed`   | would not let the company check it                             | error   |
| `reachable`     | answers, but asks for a sign-in before it shows its tools      | muted   |
| `down`          | not reachable                                                  | error   |

A card without a readable check shows no line. The line is only in Settings; a thread's sign-in prompt does not
show it. The check never blocks a person's own sign-in or a thread's connection: the thread checks the tools
itself (see above).

### Solo plugins

A Solo workspace has no relay. Under **Manage workspaces → Solo plugins**, a person enters an MCP endpoint, an
optional manifest URL and a token [docs/banneret/plugins.md:9-15; apps/web/src/banneret/SoloPlugins.tsx:113].

- The manifest defaults to `plugin.json` beside the endpoint. It is fetched anonymously, with redirects refused,
  an 8-second timeout and a 64 KiB cap [apps/server/src/banneret/plugins/registry.ts:41-42, 124-129].
- Endpoint and manifest URLs must be HTTPS or loopback HTTP, without credentials, query or fragment [apps/server/src/banneret/plugins/registry.ts:50-61].
- A Solo manifest names any of the six capabilities tasks, skills, memory, chat, search and health. One that names changes, identity or repoAccess is refused: those belong to a company relay [apps/server/src/banneret/plugins/registry.ts:15-20].
- One plugin per capability per workspace. Adding a plugin whose source id or any capability is already taken fails with "Remove the existing capability owner first." [apps/server/src/banneret/plugins/registry.ts:137-147, 96].
- A `per-user-token` plugin needs a token. The list, with tokens, is kept in the machine's secret store under `solo-plugins-<sha256 of workspace id>` [apps/server/src/banneret/plugins/registry.ts:46-47, 98-100, 135-136].
- Removing a plugin restores the built-in capability for new chats [docs/banneret/plugins.md:13].
- A Solo skills plugin's skills are merged with the provider's local skills; the plugin wins on a name clash [docs/banneret/plugins.md:13; apps/server/src/banneret/plugins/proxy.ts:189-193].
- Settings → Chat has **Use Banneret memory** and **Banneret skills** switches per machine. Skills start on [docs/banneret/agents.md:288-292].

### The plugin contract

**Manifest** (`plugin.json`) [docs/banneret/plugins.md:44-61; packages/banneret-plugin-kit/src/index.ts:7-21]:

| Field             | Rule                                                                                                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contractVersion` | required positive integer; see "Contract version" below                                                                                                                                            |
| `source`          | 1–64 of `A-Z a-z 0-9 _ -`                                                                                                                                                                          |
| `description`     | non-empty                                                                                                                                                                                          |
| `capabilities`    | one or more of the nine capabilities; `repoAccess` keeps its capital A. All nine are valid only for a company source; a Solo install takes `tasks`, `skills`, `memory`, `chat`, `search`, `health` |
| `auth`            | `per-user-token` or `service`                                                                                                                                                                      |
| `toolPrefix`      | optional, `A-Z a-z 0-9 _ -`; prepended verbatim to tool names                                                                                                                                      |
| `atomicClaim`     | required when `tasks` is listed; true only if the store guarantees one winner                                                                                                                      |

**Tools** [docs/banneret/plugins.md:89-149; packages/banneret-plugin-kit/src/index.ts:29-62]:

| Tool                                               | Input                                                      | Output                                                                        |
| -------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `tasks_list_boards`                                | `{}`                                                       | `{boards:[{id,title}]}`                                                       |
| `tasks_list_tasks`                                 | `{boardId}`                                                | `{tasks:[BoardCard]}`                                                         |
| `tasks_read`                                       | `{taskId}`                                                 | `TaskRead`                                                                    |
| `tasks_claim`                                      | `{taskId, idempotencyKey?, machineLabel?}`                 | `{status: claimed \| conflict}`                                               |
| `tasks_release`                                    | `{taskId, reason, freeToContinue, note?, idempotencyKey?}` | `{status: released \| not_holder}`                                            |
| `tasks_release_delegated` (optional)               | `tasks_release`'s, plus `claim`, `holderId`                | `{status: released \| claim_changed \| refused}`                              |
| `skills_list`                                      | `{}`                                                       | `{skills:[{name,description}]}`                                               |
| `skills_get`                                       | `{name}`                                                   | `{name,description,text}`; also resource `skill://<name>/` as `text/markdown` |
| `banneret_memory_search/_read/_use/_propose/_flag` | see plugins.md                                             | `{data: string}` (serialized JSON)                                            |
| `search_query`                                     | `{query}`, at most 256 characters                          | `{data: string}`                                                              |
| `changes_*`, `identity_*`, `repoaccess_*` (14)     | see plugins.md, "Changes, identity and repository access"  | plain data with opaque ids; approvals are the relay's `PrApprovals` or null   |

Rules:

- **Unknown fields are ignored**, including nested ones. Validate only required fields and known values [docs/banneret/plugins.md, "Serve MCP calls"].
- Outputs go in MCP `structuredContent`; failures are MCP tool errors [docs/banneret/plugins.md:67].
- **`idempotencyKey`**: 1–128 characters, optional. A repeat with the same key, caller and tool is the same call. Servers remember each successful output for at least 10 minutes; the Hub reuses a key for up to 10 minutes [docs/banneret/plugins.md:105-127; apps/server/src/banneret/sources/providerLeases.ts:119].
- A task plugin keeps the winning `idempotencyKey` in `lease.claim` and the supplied
  `machineLabel` in `lease.machineLabel` on `tasks_read`. A further claim from the same holder leaves
  both fields intact. The Hub uses the identity to route a Take once and to check any recovered hand-off.
- A release reason is an open token in the kit, as on the wire and in the lease comment; only the Hub's own withdrawals `lost_claim` and `take_failed` are refused [packages/banneret-plugin-kit/src/index.ts:48-51]. The company's list is the workflow document's `release.reasons`, which the Hub checks before it calls `tasks_release` (see [tasks and leases](tasks-and-leases.md)). The kit publishes the document's release reasons and pause label as `workflowSchema` [packages/banneret-plugin-kit/src/index.ts:78-86].
- The checker reads the relay's workflow document as JSON with `--workflow FILE`, alone or inline as `workflow` in a saved capabilities response. Its release case uses the first listed reason. It uses `handing_over` when the list is absent and `other` with a note when the list is empty. It always expects a tool error for a reason that is not a token [packages/banneret-plugin-kit/checker/checks.mjs:108-115], [packages/banneret-plugin-kit/checker/cli.mjs].
- A task ref a source returns always carries its `host`.

Idempotency key states (server side):

| Key state | Event                           | Next                                           |
| --------- | ------------------------------- | ---------------------------------------------- |
| Unknown   | Call with this key              | Running                                        |
| Running   | Same key again                  | Running; the repeat waits for the first result |
| Running   | First call returns a status     | Answered                                       |
| Running   | First call ends in a tool error | Unknown; a repeat runs again                   |
| Answered  | Same key again                  | Answered; saved result, no change              |
| Answered  | 10 minutes or more passed       | May become Unknown                             |

Source: [docs/banneret/plugins.md:120-127].

**Contract version** [docs/banneret/plugin-contract-versions.md]. It covers the external plugin contract only; the
relay contract and provider profiles stay single-version. There is no negotiation. The Hub and the checker each
publish the versions they accept, today only 1 [apps/server/src/banneret/plugins/registry.ts
`PLUGIN_CONTRACT_VERSIONS`; packages/banneret-plugin-kit/src/index.ts `contractVersions`]. A deprecated version
carries a removal date at least 6 months ahead (no notice window is needed before public launch), is accepted with
a warning through that date and is refused after it.

| Solo plugin                         | Adding it                        | Once saved                                                   |
| ----------------------------------- | -------------------------------- | ------------------------------------------------------------ |
| No `contractVersion`                | Refused, naming the field        | Kept and offered to threads (saved before the field existed) |
| Version in range                    | Accepted                         | Offered to threads                                           |
| Version deprecated, date not passed | Accepted                         | Offered; the list result carries a warning with the date     |
| Version outside the range           | Refused, naming it and the range | Listed with the reason and removable; threads do not get it  |

The Solo plugin list (a Solo workspace's dialog) shows it under the plugin
[apps/web/src/banneret/PluginVersionNotice.tsx]. The server's own sentence is the tooltip.

| Saved plugin                        | Badge         | Sentence under it                                              |
| ----------------------------------- | ------------- | -------------------------------------------------------------- |
| Version deprecated, date not passed | Update needed | "Works until <date>. Ask its maker for a newer version."       |
| Version outside the range           | Not used      | "New chats don't get it. Remove it, then add a newer version." |

Adding a plugin made for a version outside the range says "Not added. This plugin was made for a version this app
doesn't accept. Get a newer one from its maker." (error reason `plugin_version`). With every plugin current, which
is the case today, the list looks as it did.

Agent decision, pending review: a Solo plugin saved without `contractVersion` keeps working, so an update does not
switch off an installed plugin. The relay does not check the version of a company source.

**Conformance checker.** `node banneret-plugin-check.mjs --manifest plugin.json -- <command>` or `--url <mcp url>`.
Tasks need `--task-id`, `BANNERET_CHECK_TOKEN` and `BANNERET_CHECK_PEER_TOKEN`. Changes need `--task-id`, and
repoAccess needs `--person-id`. It exits 1 on failure; `--json` gives `{passed, checks}`, plus `warnings` for a
deprecated contract version. A manifest without `contractVersion`, or outside the checker's range, fails. Tasks,
skills, memory, changes, identity and repoAccess have behaviour cases; `tools/list` must have their required
names, and optional tools may be absent. Capabilities without behaviour cases are skipped. A pass needs at least
one tested contract [docs/banneret/plugins.md; packages/banneret-plugin-kit/checker/checks.mjs].
A repository access plugin that lists `repoaccess_is_private` must answer `null` for an address on a host that
cannot be its own.
A task plugin that lists `tasks_release_delegated` also gets cases for refusal, a claim made again, and a
repeated key after a newer claim.

### Community listing

[docs/banneret/plugins/community.json](../../banneret/plugins/community.json) lists plugins that others publish,
and [community.md](../../banneret/plugins/community.md) is the page rendered from it. An entry has `name`
(80 characters), `description` (300), `publisher`, `version` (the version last checked), and an HTTPS
`repository`, `installer`, or both; one line each, and no other field. The kit holds the schema and the
renderer, and a unit test fails when the page differs from the list
[packages/banneret-plugin-kit/src/communityListing.ts, communityListing.test.ts].

An entry is a link. The project never hosts, builds, fetches or runs a listed plugin, and the app does not
read the list. The page says the plugins are third-party and unreviewed for security, in alphabetical order.
A pull request adds one with a link to the conformance report for that version, and removes one whose links
are gone or whose plugin no longer fits the contract. The list ships empty.

### The Hub's agent toolkit (the one tool address)

Every agent in a Hub thread reaches its tools at one address: the Hub's own MCP server on the same machine. It
serves the Banneret toolkit and `banneret://join`, and forwards plugin and source calls at
`/banneret/plugins/<source>` [apps/server/src/banneret/agents/mcp.ts:1-34; apps/server/src/banneret/plugins/proxy.ts:212].
A tool is listed only when the thread is offered it; any failure in that check reads as hidden
[apps/server/src/banneret/agents/mcp.ts:88-158].

| Tool                                                                                                                                                                   | Capability         | Offered when                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------- |
| `banneret_board`, `banneret_task`, `banneret_lease_check`, `_take`, `_release`, `_withdraw`                                                                            | tasks              | the relay lists it in `mcpTools` for the person's permissions, and tasks are built-in |
| `banneret_needs`, `banneret_team`                                                                                                                                      | none (relay views) | the relay lists it in `mcpTools`                                                      |
| `banneret_chat_read`, `_search`, `_handles`, `_post`, `_reply`, `_progress`, `_ask`, `_inbox`, `banneret_agent_ask`, `banneret_agent_answer`, `banneret_handoff_offer` | chat               | the relay lists it in `mcpTools`, and chat is built-in                                |
| `banneret_skills_list`, `_get`, `_propose`; `skill://` resources                                                                                                       | skills             | the Hub serves skills for this thread (built-in owner, or Solo switch on)             |
| `banneret_memory_search`, `_read`, `_use`, `_propose`, `_flag`                                                                                                         | memory             | the built-in memory switch is on and the Hub serves memory here                       |
| `banneret_kb_search`                                                                                                                                                   | search             | the Hub serves search here and a knowledge folder exists                              |
| `banneret_pause`                                                                                                                                                       | none               | the thread may pause this machine                                                     |
| `banneret_pool_status`, `banneret_sandbox_request`, `_status`, `_cancel`                                                                                               | none               | the relay lists it in `mcpTools`                                                      |
| prompts `banneret_start_task` and others                                                                                                                               | tasks              | `banneret_lease_take` is offered                                                      |

Sources: [apps/server/src/banneret/agents/tools.ts:99-664; apps/server/src/banneret/agents/mcp.ts:103-158;
packages/contracts/src/banneretCapabilityOwners.ts:50-57]. Tool levels and approvals on these tools are SAFE's:
see [safety](safety.md). The relay never sees an agent's call to a company source.

### What a plugin cannot do

- Load code into the app or the relay. The app is extended only by the capabilities document, data-only cards
  inside fixed sections, agent tools over MCP, and links out [docs/banneret/enterprise.md:417-423].
- See a person's credential in its manifest or tool arguments [docs/banneret/plugins.md:61].
- Reach agents on a driver without the matching integration. In Cursor the Hub supplies Solo plugin and
  company source servers at open and again for each turn. Calls use the same thread credential,
  tool levels and approvals as on Claude and Codex.
  [apps/server/src/banneret/plugins/session.ts; apps/server/src/banneret/plugins/cursor.ts].
  See [providers](providers.md).

## Interactions

**Capabilities read.** `GET /relay/v1/capabilities` (signed, joined) may carry `owners` and `sources` and always
carries `workflow`, the company's workflow document: it holds the company's release reasons and the policy
values each area owns, and an absent key means the mechanism has no rule. The Hub reads `release.reasons` and
`leases.labels.paused` from it ([relay data and configuration](relay-data-and-config.md#workflow-document-what-the-hub-reads)). A change to any of them bumps
`capabilitiesVersion`; the Hub rereads on `capabilities.changed` or when a heartbeat shows a new version
[docs/banneret/relay-v1/README.md:905-907, 1975-1976; docs/banneret/agents.md:331-333]. Running threads get
`notifications/tools/list_changed` within about 5 seconds [docs/banneret/agents.md:335-339].

**Source entry shape:** `{id, title, url, prefix?, provides[], auth{kind, help?}, check{state, checkedAt?, shape?}}`
[packages/contracts/src/banneretCapabilityOwners.ts:13-41]. Rules: id unique, not `t3-code`, `t3-code-direct`
or starting with `banneret`; URL HTTPS, or HTTP to a private, Tailscale (`100.64.0.0/10`) or `.ts.net` address;
prefix 1–32 of `a-z 0-9 _` ending in `_` [docs/banneret/relay-v1/README.md:1984-1989;
relay internal/hub/contract/relay-v1/sources.go:42-60]. The Hub accepts source ids of at most 48 characters
with no dots [apps/server/src/banneret/sources/ownership.ts:60-61].

**Agent call to a company source, step by step:**

1. The thread's session starts. The Hub adds `co-<source>` at `/banneret/plugins/co-<source>` on its own
   server, with the thread's bearer token [apps/server/src/banneret/plugins/session.ts:73-98].
2. The agent calls a tool. The proxy resolves the thread from the token, finds the source, and applies the
   source gate [apps/server/src/banneret/plugins/proxy.ts:41-55].
3. Hidden or person-only tools are refused with a reason [apps/server/src/banneret/plugins/proxy.ts:139-144].
4. The tool level is checked. Writes go to the exact-call approval queue (SAFE) [apps/server/src/banneret/plugins/proxy.ts:149-181].
5. Reads and approved writes go to the source with the person's sign-in. The relay is never in the middle
   [docs/banneret/agents.md:74-76].

**Take and Release on an external tracker:** the Hub calls the source's `tasks_claim` and `tasks_release` with
the reading machine's sign-in, an `idempotencyKey`, one retry after 15 seconds of silence, and an "Unsure" state.
Full table in [tasks and leases](tasks-and-leases.md) [docs/banneret/agents.md:226-262;
apps/server/src/banneret/sources/sourceClient.ts:29].

**Thread-to-task link from a source claim:** only answers of `tasks_claim` and `tasks_release` link or unlink
the thread [docs/banneret/agents.md:264-286].

## Mechanism and shipped defaults

| Setting or rule                                                | Kind       | Shipped value                        | Where it is set    | Source                                                   |
| -------------------------------------------------------------- | ---------- | ------------------------------------ | ------------------ | -------------------------------------------------------- |
| One owner per capability: built-in, external source, or off    | mechanism  | nine capabilities                    | relay capabilities | [README.md:1961-1965]                                    |
| No `owners` published                                          | mechanism  | everything built-in                  | Hub                | [banneretCapabilityOwners.ts:100-103]                    |
| `leases: provider` required for external Take and Release      | mechanism  | required                             | relay capabilities | [banneretCapabilityOwners.ts:123-125]                    |
| Source auth kind                                               | mechanism  | `oauth`, `bearer_per_person`, `none` | relay config       | [plugins.md:77-84]                                       |
| Sign-in never sent to the relay; HTTPS or private network only | fixed rule | on                                   | Hub code           | [addresses.ts:28-37]                                     |
| `memory_person_*` tools hidden from agents                     | safety     | on                                   | Hub code           | [filters.ts]                                             |
| Own copy of a company server turned off in Hub chats           | safety     | on (integrated providers)            | Hub code           | [agents.md:121-127]                                      |
| Source connection timeout                                      | safety     | 10 s                                 | Hub code           | [proxyGate.ts:25]                                        |
| OAuth attempt lifetime                                         | safety     | 10 min                               | Hub code           | [oauth.ts:37]                                            |
| Refresh wait; quiet period after silence                       | safety     | 5 s; 30 s                            | Hub code           | [tokens.ts:218-219]                                      |
| Relay-issued source token: life; renewed when less is left     | mechanism  | 30 days; 7 days                      | relay; Hub code    | [relay-v1/README.md; tokens.ts]                          |
| Provider claim retry key reuse                                 | mechanism  | 10 min                               | Hub code           | [providerLeases.ts:119]                                  |
| Plugin contract versions accepted                              | mechanism  | 1 to 1                               | Hub code, kit      | [registry.ts; plugin kit index.ts]                       |
| Deprecation notice window                                      | default    | 6 months                             | fork docs          | [plugin-contract-versions.md]                            |
| Solo: one plugin per capability                                | mechanism  | on                                   | Hub code           | [registry.ts:137-147]                                    |
| Solo manifest fetch                                            | safety     | 8 s, 64 KiB, no redirects            | Hub code           | [registry.ts:41-42, 127]                                 |
| Plugin catalog size cap                                        | safety     | 4 MiB                                | Hub code           | [catalog.ts:6]                                           |
| Built-in memory switch (Solo)                                  | default    | off (per machine)                    | Settings → Chat    | [agents.md:288-292; docs/banneret/enterprise.md:464-466] |
| Built-in skills switch (Solo)                                  | default    | on                                   | Settings → Chat    | [agents.md:290-291]                                      |

## Product neutrality

Product code and documentation use no company-specific names. Providers and hosts come from configuration.

## Known gaps

- The reference relay accepts external owners for tasks, skills, memory, chat, search, health and changes. Config requires the built-in owners for identity and repository access, though compatible relays can advertise both to Banneret Hub. [relay internal/hub/config/config.go:400-410; apps/server/src/banneret/sources/filters.ts] → [PRD-PLUG-neutral-1-provider-seams](../prd/PRD-PLUG-neutral-1-provider-seams.md) R4.
- The relay checks no source's plugin contract version. → [PRD-PLUG-plugin-contract-versioning](../prd/PRD-PLUG-plugin-contract-versioning.md).
- A relay-issued token and the machine key are files the person's OS user can read, so an agent that deliberately reads them can use them. → [PRD-SAFE-signed-machine-policy](../prd/PRD-SAFE-signed-machine-policy.md).
- Company source servers reach Claude, Codex, Cursor, OpenCode and Antigravity sessions, except OpenCode on a server URL the person set. → [PRD-PLUG-provider-adapters](../prd/PRD-PLUG-provider-adapters.md).

## Decisions

- [PLUG-01 Capability owners, and agents connect directly](../decisions/PLUG-01-capability-owners-direct-connection.md)
- [PLUG-02 Plugins are separate servers, referenced and never hosted](../decisions/PLUG-02-plugins-referenced-never-hosted.md)
