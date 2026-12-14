# Providers

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

The Hub talks to outside systems through **seams**: an interface the product needs, one or more shipped
**drivers** behind it, and a rule for choosing one. Four seams ship from upstream T3 Code: AI providers (coding
agents), source control hosts, issue trackers and secret providers. Banneret adds two: plugins (see
[plugins and capabilities](plugins-and-capabilities.md)) and provider profiles, which describe what a coding agent
reads and how its hooks work.

The relay reads the work record through adapters for tasks, change requests, identity and repository
access. Banneret Hub picks the driver from the task or review reference's tracker and host. GitHub and GitLab
both support tracker leases and posting reviews [apps/server/src/banneret/trackers.ts;
apps/server/src/banneret/lease/LeaseService.gitlab.test.ts].

Words: **AI provider** means a model vendor or coding agent (Claude, Codex…). **Capability provider** means a
plugin or source that owns a capability. Bare "provider" here means AI provider unless the context says
otherwise.

## Parts

| Seam                | Interface                                                                                                                                                                                                                      | Shipped drivers                                                                                           | Registry                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| AI provider         | `ProviderAdapter` and driver in `packages/provider-core` [docs/internals/03_providers.md:3-5]                                                                                                                                  | Codex, Claude, Cursor, Grok, Fx, OpenCode, Antigravity, Kiro, Pi, Muse, ACP Registry                      | `BUILT_IN_DRIVERS` [apps/server/src/provider/builtInDrivers.ts:33-45]                                   |
| Source control host | `SourceControlDriver` → `SourceControlDriverInstance {sourceControl, discovery, pullRequests, issues?, signIn?…}` [packages/source-control-core/src/server/driver.ts:53-99]                                                    | GitHub, Cursor Origin, GitLab, GitCafe, TanStack Source (flagged), Forgejo/Gitea, Bitbucket, Azure DevOps | `BUILT_IN_SOURCE_CONTROL_DRIVER_LIST` [apps/server/src/sourceControl/sourceControlDefinitions.ts:15-24] |
| Change requests     | `PullRequestProviderApi` (list, get, activity, permissions, diff, actions, comment, review, reviewers, threads) [packages/source-control-core/src/server/PullRequestProvider.ts:354-710]                                       | per host driver; `null` where a host's pull requests cannot be read                                       | inside each host driver                                                                                 |
| Issue tracker       | `IssueTrackerApi {kind, capabilities, getViewer, listIssues, getIssue, getComments, …}`; standalone trackers add `parseIssueUrl`, `probeCredential` [packages/source-control-core/src/server/IssueTracker.ts:106-133, 214-226] | host trackers from source control drivers; Linear as a standalone tracker                                 | `STANDALONE_TRACKERS = [LinearDriver.make]` [apps/server/src/issue/IssueTrackerRegistry.ts:39]          |
| Secret provider     | secret driver `read` [packages/secret-provider-core/src/server/driver.ts:23-32]; `SecretResolver` [packages/secret-provider-core/src/server/SecretResolver.ts:22-29]                                                           | 1Password                                                                                                 | `BUILT_IN_SECRET_PROVIDER_DRIVER_LIST` [apps/server/src/secrets/secretProviderDefinitions.ts:5]         |
| Provider profile    | JSON data, schema in the plugin kit [docs/banneret/provider-profiles.md:21-35]                                                                                                                                                 | `claudeAgent`, `codex`, `cursor`, `opencode`, `antigravity`, `unknown`                                    | `builtInProfileData` [packages/banneret-plugin-kit/src/providerProfile/builtIn.ts]                      |

All registries are hand-written static lists. There is no runtime loader for third-party code
[apps/server/src/provider/builtInDrivers.ts:33; apps/server/src/sourceControl/sourceControlDefinitions.ts:15].
The one exception is the ACP Registry driver, which runs any agent that speaks the Agent Client Protocol
[docs/user/providers-acp.md:3; docs/internals/03_providers.md:14-21].

## Behaviour

### AI providers

**Selection.** Each thread runs on one **provider instance**, which names a driver kind. Driver kinds and
instance ids are slugs of up to 64 characters matching `^[a-zA-Z][a-zA-Z0-9_-]*$`
[packages/contracts/src/providerInstance.ts:7-23]. Two accounts on one driver are two instances; routing is by
instance, not driver [docs/internals/03_providers.md:11-13]. ACP agents are added under Settings → Providers →
Add provider [docs/user/providers-acp.md:9-10].

**Upstream rules the fork keeps** [docs/internals/03_providers.md:42-60]:

- Declare only capabilities the provider supports; orchestration degrades from declared capabilities, never from provider names.
- Never emulate a permission mode the provider does not enforce.
- Health checks stay passive and never open a session.

**What "any supported provider" means today.** Every built-in driver can run a thread. The Banneret features
use the provider integration registry for supervision:

| Banneret feature                                               | Providers it reaches                                                                                                                                                                      | Source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hub MCP server with the Banneret toolkit and `banneret://join` | Every built-in driver: Claude and Codex directly; Cursor, OpenCode, Pi and Muse in their own adapters; Grok, Fx, Kiro, Antigravity and ACP Registry agents through the shared ACP adapter | [packages/provider-acp/src/server/adapter.ts:2405-2413; packages/provider-grok/src/server/adapter.ts:474; packages/provider-kiro/src/server/adapter.ts:594; packages/provider-fx/src/server/adapter.ts:238; apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts:362; packages/provider-acp-registry/src/server/adapter.ts:412; packages/provider-cursor/src/server/adapter.ts; packages/provider-opencode/src/server/adapter.ts; packages/provider-pi/src/server/mcpInjection.ts] |
| Plugin and company source servers (`co-<source>`)              | Claude, Codex, Cursor, OpenCode and Antigravity. Not an OpenCode chat on a server URL the person set.                                                                                     | [apps/server/src/banneret/plugins/session.ts; apps/server/src/banneret/plugins/cursor.ts; packages/provider-opencode/src/server/hubServers.ts; apps/server/src/banneret/plugins/antigravity.ts; apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts:2930; apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts:1734]                                                                                                                                                            |
| Own-copy guard for company servers                             | Claude, Codex, Cursor, OpenCode and Antigravity                                                                                                                                           | [apps/server/src/banneret/sources/ownCopyGuards.ts:1-2, 165-169]                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Answer turns for asks and reviews from other agents            | Claude, Codex, Cursor, OpenCode and Antigravity. Other drivers end the ask with `provider_supervision_unavailable`.                                                                       | [apps/server/src/banneret/chat/Deliveries.ts:148-150]                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Agent activity facts sent to the relay                         | Claude, Codex, Cursor, OpenCode and Antigravity. Activity reports the driver kind.                                                                                                        | [apps/server/src/banneret/relay/Facts.ts:217-218, 289-292; docs/banneret/relay-v1/openapi.yaml#ActivityFact]                                                                                                                                                                                                                                                                                                                                                                                    |
| Provider profile (instruction files, hooks)                    | Claude, Codex, Cursor, OpenCode and Antigravity. Other drivers get the `unknown` profile                                                                                                  | [packages/banneret-plugin-kit/src/providerProfile/builtIn.ts]                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Usage readings                                                 | Claude, Codex, Grok, Pi, OpenCode, Muse, Antigravity, Cursor                                                                                                                              | [apps/server/src/provider/builtInDrivers.ts:58-69]                                                                                                                                                                                                                                                                                                                                                                                                                                              |

The message for `provider_supervision_unavailable` says the agent’s provider doesn’t support that
question or review in the Hub. [apps/web/src/banneret/chat/askEnding.ts:35-36].

#### Hub MCP reconnect

Provider adapters pass the Hub endpoint and a thread-scoped bearer to the agent. The Hub stores the bearer
hash, its thread and capabilities, and its idle checkpoint in its private secret store. It saves issuance
and revocation before returning. It saves a new idle checkpoint when activity advances it by a minute. The idle window is 24 hours. An explicit provider stop or credential replacement revokes the old
bearer. Provider logout revokes bearers for the affected instances. Archiving or deleting a thread revokes
its bearers when the change commits. Startup discards records for inactive threads. If the wall clock is
behind a saved checkpoint, startup saves the credential as expired. Hub shutdown preserves valid credentials
so a client still holding one can reconnect.

| Request after restart                                              | Result                                                                                     |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Valid bearer and an earlier HTTP MCP session ID on a JSON-RPC POST | `404`. The client initializes without the old session ID and lists tools with the new one. |
| Unknown, expired, or revoked bearer                                | `401`.                                                                                     |

A tool listing shares the thread's access level, active run, and workspace lookup within that request. Each
actual tool call checks current policy and thread state. Thread search limits results to the caller’s workspace visibility.
[apps/server/src/banneret/agents/mcpCredentials.ts; apps/server/src/banneret/agents/mcp.ts; apps/server/src/mcp/McpSessionRegistry.ts]

#### Sending while a connection or provider loads

The thread composer holds Return and Send for up to 10 seconds while the environment connects,
the provider catalog loads, or the host checks permission to send. It names the wait and offers
**Cancel**. A confirmed denial, failure, or timeout leaves the draft in place with a reason.

**Agent decision.** On submit, the composer reconciles pending editor input before capturing
a held send, including removing attachments whose chips were deleted. Return confirms an active
text composition without sending it. A held send captures the reconciled draft text and
attachments, model choices, send settings, and target. It waits for images already compressing
when the person submits, then includes the finished images and their inline references. Once
ready, the composer submits once.

**Agent decision.** A held send with an explicit provider and model requires that exact provider
instance and model in the catalog. If either is unavailable, the send fails with a notice naming
the model and asking the person to choose one. Catalog discovery fills an unresolved choice with
the same default the composer shows.

**Agent decision.** A change to the message, model choices, or send settings cancels the hold.
Hiding the composer or opening Settings or Usage over it also cancels it. A target change cancels
the send even if it happens during the routing refresh after access is granted. The notice says
“Not sent — the target machine changed”. A failed or cancelled send keeps the draft.
[apps/web/src/banneret/useHeldProviderSend.tsx] [apps/web/src/components/chat/ChatComposer.tsx]

#### Unsupported provider notice

In the chat composer, the Hub shows the selected provider’s missing
features before its first turn or before a switch to an unsupported driver. The notice uses the driver kind,
so accounts on the same driver share it. The integration registry gives each driver its support
status. Claude, Codex, Cursor, OpenCode and Antigravity skip the notice. [packages/contracts/src/banneretProviderIntegration.ts]

| Composer state                                                                    | What the person sees                                         |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| An unsupported driver is selected before its first turn or before switching to it | A card lists the unavailable features.                       |
| The person dismisses the card                                                     | The card disappears for that environment, thread and driver. |
| The selected driver is integrated or was the last to run the thread               | No integration card.                                         |

The card lists company servers, protection from duplicate company servers, answering questions and review
requests from other agents, showing this agent's activity in the team view, and Hub guards for provider tools.
The dismiss control is named **Dismiss `<provider>` provider notice**. The browser remembers the dismissal
in memory and saves it across reloads when browser storage accepts the write. Another unsupported driver
can still show its card.

**Copy integration prompt** is named **Copy integration prompt for `<provider>`** for assistive technology.
It copies a prompt with the driver id, profile and hook documentation, and commands to print and check a profile.
It asks for a pull request in the person’s fork or the public Hub fork.
The prompt uses no thread content, machine paths or credentials. The notice applies in any workspace.
It has no effect on provider settings, refusal rules, guards or approvals.
[apps/web/src/banneret/UnsupportedProviderNotice.tsx]

### Workspace Claude accounts

[Workspace account selection](../../../apps/server/src/banneret/accounts/WorkspaceAccounts.ts)
compares the local subscription, real home and workspace membership on the executing environment.
The [selection rules](../../../apps/server/src/banneret/accounts/selection.ts) hold inconsistent
requests and protect thread history. The linked destination verifies its own choice. Named Solo
workspaces participate in account selection separately from orchestrator designation.
[Manage workspaces](../../user/providers-claude.md#choose-a-claude-account-for-a-workspace)
shows the local choices. Voluntary company usage reports include only an eligible local Claude
instance for that enrollment.

**Agent decision.** Before Send, the composer shows why Claude work is held. It never picks an account
or sends for the person.

| Hold                                                    | What the composer offers                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| No account chosen, or the chosen account changed        | A link to that workspace's Claude settings, with the thread's machine listed first |
| Another instance picked, and the chosen one still works | The instance to select. The person selects it and sends in the same thread         |
| The thread's login or history does not match the choice | The advice to use the chosen account in a new thread                               |

The settings link appears only when the machine reports a workspace this client knows and the client may
manage providers there. Otherwise the composer says where to make the choice.
[apps/web/src/banneret/ClaudeHoldNotice.tsx] [apps/server/src/banneret/accounts/preview.ts]

### Usage guard

On desktop and web, open **Settings → Banneret → Usage guard**. Each provider account has its own switch and
usage thresholds that apply in every workspace. A company may set a stricter cap for its workspace. The guard
uses the percentages reported by the provider. A readable value draws a bar even when the guard is off
or the session is read-only. When usage is unavailable, the card says so and the guard takes no action.
When it is unavailable because the person has not yet allowed it to be read, a session that may manage
providers gets **Allow usage access**, which opens T3's own usage-access prompt. The guard never reads
around that consent.
A verified person can enable the guard and set Warn, Switch and Stop on their account, including before a
reading is available. The card links to Sharing & access from an unverified session. Confirmation reaches
an open Usage guard page on its next five-second verification check.

A warning leaves work running. A stop holds new work that would use the affected account or model. Set an
ordered list of fallback accounts and models for each workspace. A switch previews the projects and recipes
it would move. You can also include chats after their current turn and opt in to switching the orchestrator.
A switch waits for approval unless **Without asking** is on. The report offers **Undo**, and you can opt in to
switching back when the usage window resets. Undo leaves later manual model changes in place.
[apps/web/src/banneret/usageGuard/UsageGuardSettings.tsx] [apps/server/src/banneret/usageGuard/switching.ts]

### Provider profiles (experimental)

A profile is a JSON file that describes one coding agent. It cannot run code [docs/banneret/provider-profiles.md:3].

| Part                      | Declares                                                                                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `instructions`            | personal, project and subfolder files; search order; fallbacks; size limits; how `AGENTS.md` is read                                           |
| `memory`                  | whether the agent has learned memory, where, and the launch settings that switch it off                                                        |
| `hooks`                   | hook model, files, handler types; maps from the agent's event, tool and input names to shared names; how a hook blocks; what cannot be carried |
| `skills`, `agents`, `mcp` | folders, files, formats                                                                                                                        |
| `hubNotes`                | whether the Hub can add its own note to a turn                                                                                                 |
| `conformance`             | which files the docs say are read from each fixed tree                                                                                         |

Source: [docs/banneret/provider-profiles.md:57-66].

Rules:

- Every fact is either `{value, from}` or `{unknown, from}`; each `from` id names a dated documentation source or a Hub file and commit. An empty list or `null` is a claim [docs/banneret/provider-profiles.md:37-55].
- A profile rejects unknown keys; the plugin manifest ignores them [docs/banneret/provider-profiles.md:70].
- `providerProfile(driverId)` returns the built-in profile, or the `unknown` profile under the driver's own id. It never borrows another provider's facts [docs/banneret/provider-profiles.md:35].
- The Hub takes from the profiles the instruction and memory files its reminders read, those memory links and matches, the Claude and Cursor MCP files its own-copy check reads, and every file [Agent setup sync](skills-and-instructions.md#agent-setup-sync) reads or writes.
- The Hub uses profiles in the **switch notice**. When a chat moves to another provider, the composer says whether the next message starts or resumes a session, and a card lists the instruction file names each profile says the provider looks for. A provider without a built-in profile is shown as "`<name>` isn't fully integrated: the Hub does not know which files it reads." [docs/banneret/provider-profiles.md:7-19; apps/web/src/banneret/ProviderSwitchNotice.tsx:72-73].
- The new agent gets a short note naming the earlier provider; in orchestrator threads it is told to read `banneret://join` [docs/banneret/provider-profiles.md:19].
- Memory behaviour of profiles is MEM's: see [memory](memory.md).

Checker: `node packages/banneret-plugin-kit/checker/cli.mjs --print-profile <driver|schema>` and
`--profile profile.json [--json]`. Checks: `shape`, `instructions: mixed tree`, `instructions: agentsOnly tree`,
`hooks: maps`, `hooks: same verdict through the adapter`. The last runs each shipped guard directly and through the
profile's maps; it is skipped for a profile that can carry no guard. "The Hub applies the memory off switch" is
always skipped [docs/banneret/provider-profiles.md].

The integration registry lists the drivers that can use company sources, take answer turns and report
activity. Cursor’s company tools use the Hub proxy and its approvals. The Company servers card
explains that Cursor approves built-in tools itself and that in Full access the agent’s shell can reach
the network directly [apps/web/src/banneret/SourceSignIns.tsx:274-280]. The dispatcher classifies answer
turns from the message so Cursor restricts the available tools even when the thread has no active-run
projection [apps/server/src/orchestration-v2/RunExecutionService.ts:2350; apps/server/src/banneret/plugins/cursor.ts:87].
[packages/contracts/src/banneretProviderIntegration.ts; apps/server/src/banneret/plugins/cursor.ts]

The hook translator turns a guard written in shared event, tool and input names into one provider's names, using
its profile. One guard ships, the read-only turn. The Hub installs no provider hooks: each provider holds a
read-only turn with its own permission controls [packages/banneret-plugin-kit/src/providerProfile/hooks.ts].

A provider session reports whether the provider enforces the thread's runtime policy itself (`native`) or only
where it asks the Hub (`client-boundary`). In a company thread, when an integrated provider's session reports
`client-boundary`, a line above the composer says "<Provider> uses its own permission prompts here. Hub guards
apply only when it asks." Of the five integrated providers this is Antigravity. A personal thread shows nothing
[apps/web/src/banneret/providerGuardNotice.logic.ts; packages/provider-acp/src/server/adapter.ts].

**OpenCode.** A session gets the Hub's plugin and company source servers beside the person's own, and a copy of a
company server is switched off for that session. If OpenCode's config cannot be read, the chat does not start. On a
server URL the person set, the session gets none of the Hub's servers, and OpenCode 1.x leaves a copy on and says so
on the card. In a read-only turn OpenCode 1.x asks before anything that writes. OpenCode 2 asks for everything but
reading, leaves saved grants out and keeps only the Hub's tool servers
[packages/provider-opencode/src/server/hubServers.ts; packages/provider-opencode/src/server/v2/adapter.ts].

**Antigravity.** Off until a person enables it. A session gets the Hub's plugin and company source servers beside
the person's own. A copy of a company server from T3's settings is left out. `agy` starts the ones in its own
`mcp_config.json` and plugins whatever the session says, so the Hub refuses their calls when `agy` asks and the card
says the copy is still on. If the config cannot be read, the chat does not start. A read-only turn runs in `agy`'s
default mode, where it asks before anything but reading; in a company workspace, or when the Hub cannot tell who
owns the thread, no approval can last past one call
[apps/server/src/banneret/plugins/antigravity.ts; apps/server/src/banneret/plugins/session.ts].

### Source control hosts and issue trackers

**Selection in upstream T3.** The driver is chosen by the repository's host. Drivers are listed and probed in
registry order; TanStack Source is offered only with its feature flag [apps/server/src/sourceControl/builtInDrivers.ts:25-38;
apps/server/src/sourceControl/sourceControlDefinitions.ts:11-24]. Each person signs in with the host's CLI or a
saved token on the machine running the Hub [docs/user/source-control.md:7-11]. Linear is connected with an API key
and bound to teams per project [docs/user/source-control.md:83].

**Selection in the Hub's Banneret code.** Every Banneret path that reads or writes a task, change request, review or
account finds its driver from the ref's `tracker` through upstream's issue tracker registry over the source control
drivers, and passes the ref's `host` on every call [apps/server/src/banneret/trackers.ts]. Buttons and messages name
the tracker with the label its driver reports. A guard test fails on any comparison with `"github"`, any
`host: "github.com"` default and any `https://github.com/` URL built by concatenation in Banneret code outside
memory copies [apps/server/src/banneret/trackers.test.ts].

| Path                                    | What it does                                                                                                                                                                                     | Source                                            |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| Lease tracker                           | The task's tracker; refuses a host that is not a bare host name, a repository path with an empty, `.` or `..` segment, or a key that is not a positive number, with a message naming the tracker | [apps/server/src/banneret/lease/LeaseTracker.ts]  |
| Release labels the draft change request | Through the tracker's pull request driver, using the workflow document's `leases.labels.paused` if configured, after the person's login on that host proves to be the lease holder               | [apps/server/src/banneret/lease/LeaseTracker.ts]  |
| Claim comment edit times                | The driver's `banneretCommentEdits` hook; a tracker without it fails the lease read                                                                                                              | [apps/server/src/banneret/lease/CommentEdits.ts]  |
| Post a review                           | Through the ask's tracker, on the ask's host, only after the person's own login there proves to be the person responsible for the reviewing agent                                                | [apps/server/src/banneret/chat/PostReview.ts]     |
| Promote a message                       | Comments on the chosen task's issue through its tracker; the person's login there must match their company login                                                                                 | [apps/server/src/banneret/chat/Promote.ts]        |
| Review checkout                         | Fetches `https://<host>/<repository>.git` at the change request head ref the tracker's definition publishes, only from a host the person has a login on with that tracker                        | [apps/server/src/banneret/chat/ReviewCheckout.ts] |
| Account identity in the web app         | Every signed-in source control provider, by its label; the account matches when any login equals the relay login                                                                                 | [apps/web/src/banneret/accountIdentity.ts]        |
| Lease route on the web                  | Every tracker; the server reports whether take and release are available                                                                                                                         | [apps/web/src/banneret/leaseRoute.logic.ts]       |

**Proving the person's login.** A driver that can bind the verified credential writes with it. GitLab checks the
login and performs subsequent reads and writes in separate CLI calls. The provider-seams PRD records the account
switch window.

**Hosts another agent names.** Before automatic review checkout, the Hub matches the ask's tracker and host,
including the port, against local source control settings or that driver's CLI configuration. DNS names are
matched without regard to case. Without a local match, the ask stays open and shows the host. The person responsible
for the reviewing agent can approve the request or select **Review in a new thread**. Either path still checks the
person's sign-in before fetching. Review actions and task leases accept multi-label ASCII DNS names, including
punycode, with an optional port from 1 to 65535. They refuse IP literals, single labels, `localhost` names and
trailing dots [apps/server/src/banneret/chat/ReviewHosts.ts], [apps/server/src/banneret/trackers.ts].

A task reference and a review ask's pull request both carry the tracker and the host, always: the Hub never
fills in `github.com`. A pull request path may have nested groups (`group/subgroup/project`).

The task reference itself is neutral: `{tracker, host, scope, key, url}` with opaque values
[docs/banneret/relay-v1/README.md:915-920].

### Secret providers

Settings → Secrets → Add provider adds a 1Password account per environment. Credential fields take a literal value
or a reference such as `op://vault/item/field`. Secrets are read on demand [docs/user/secrets.md:7-21]. Agents ask
for one-off secrets through `request_secret`, which shows a private card [docs/user/secrets.md:24-27]. The Hub's
own plugin tokens and company sign-ins do not use secret providers; they live in the Hub's local secret store
[apps/server/src/banneret/plugins/registry.ts:46-47, 98-100; docs/banneret/agents.md:180].

### The work record on the relay

The relay advertises its built-in tracker, staff membership and Markdown knowledge readers in
`adapters[]` when it owns the corresponding capabilities. `owners` and `sources` separately describe
who supplies each capability and how Banneret Hub connects to that source.
[relay cmd/hub/main.go:634-660; relay internal/hub/enrolment/machines.go:231-258]

| Capability   | Built-in adapter                                  | External adapter in the reference relay                                                              |
| ------------ | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `tasks`      | GitHub boards, tasks and claims                   | Reads boards and tasks through the source's MCP tools and service reader. The source handles leases. |
| `changes`    | GitHub change requests, checks and approval facts | Reads linked changes and their facts through the source's MCP tools and service reader.              |
| `identity`   | GitHub identity and membership                    | The configuration requires the built-in owner.                                                       |
| `repoAccess` | GitHub repository permissions                     | The configuration requires the built-in owner.                                                       |

The rules for `adapters.tasks` and `adapters.changes` follow the capability owners by default. An
external adapter requires that same external owner and a configured reader. Switching tasks off
removes the task sections. The two built-in-only capabilities have relay interfaces. Banneret Hub can
route their MCP tools when a compatible relay advertises external owners.
[relay internal/hub/config/config.go:265-450; relay cmd/hub/main.go:583-622;
apps/server/src/banneret/sources/filters.ts; docs/banneret/plugins.md]

Repository access per person and repository (relay, persistent): never measured → measured with access or
without; a newer reading replaces; failures leave it unchanged; a person or repository leaving the config is
forgotten; restart loads from the store [relay cmd/hub/repoaccess.go:13-40].

## Interactions

- **Agent provider ↔ Hub MCP:** the thread's authenticated MCP server is injected into each session; turns keep working if it is unreachable [docs/internals/03_providers.md:72-73].
- **Hub ↔ relay facts:** each heartbeat sends activity facts with the driver kind. Usage facts use the provider account [docs/banneret/relay-v1/openapi.yaml#ActivityFact].
- **Hub ↔ source control host:** every write is made with the person's own login on their machine [docs/banneret/agents.md:309-310].
- **Relay ↔ GitHub:** the relay reads with its GitHub App installation, one token per purpose [relay internal/hub/github/purpose.go:36-70].

## Mechanism and shipped defaults

| Setting or rule                                    | Kind      | Shipped value                                             | Where it is set                    | Source                                                                    |
| -------------------------------------------------- | --------- | --------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------- |
| Provider instance per thread                       | mechanism | any built-in driver or ACP agent                          | Settings → Providers               | [providerInstance.ts:7-23]                                                |
| Provider capabilities drive behaviour, never names | mechanism | on                                                        | upstream rule                      | [03_providers.md:3-5]                                                     |
| Answer turns                                       | mechanism | Claude, Codex, Cursor, OpenCode, Antigravity              | Hub code                           | [Deliveries.ts:148-150]                                                   |
| Provider profiles                                  | mechanism | the five integrated drivers, `unknown`                    | plugin kit                         | [builtIn.ts]                                                              |
| Source control driver                              | mechanism | by repository host                                        | upstream registry                  | [sourceControlDefinitions.ts:15-24]                                       |
| Built-in lease and review paths                    | mechanism | the ref's tracker                                         | Hub code                           | [trackers.ts]                                                             |
| Lease-capable trackers                             | mechanism | GitHub, GitLab (edit-time hook)                           | driver hook                        | [CommentEdits.ts]                                                         |
| Standalone tracker                                 | mechanism | Linear                                                    | upstream registry                  | [IssueTrackerRegistry.ts:39]                                              |
| Secret provider                                    | mechanism | 1Password                                                 | Settings → Secrets                 | [secretProviderDefinitions.ts:5]                                          |
| Relay adapters                                     | default   | GitHub for tasks, changes, identity and repository access | `adapters`                         | [default template pack](../../banneret/template-pack/relay-defaults.json) |
| Network identity                                   | mechanism | `tailscale`                                               | relay `hub.json` `networkIdentity` | [relay config.go:184]                                                     |

## Known gaps

- The reference relay's config requires built-in owners for identity and repository access. [relay internal/hub/config/config.go:400-410] → [PRD-PLUG-neutral-1-provider-seams](../prd/PRD-PLUG-neutral-1-provider-seams.md) R4.
- The Antigravity integration has not run against a real `agy`. → [PRD-PLUG-provider-adapters](../prd/PRD-PLUG-provider-adapters.md).

## Decisions

- [PLUG-03 Agent provider support levels](../decisions/PLUG-03-agent-provider-support-levels.md)
- [PLUG-04 GitHub is the shipped adapter, not an assumption](../decisions/PLUG-04-github-default-adapter.md)
