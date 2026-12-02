# Providers

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

The Hub talks to outside systems through **seams**: an interface the product needs, one or more shipped
**drivers** behind it, and a rule for choosing one. Four seams ship from upstream T3 Code: AI providers (coding
agents), source control hosts, issue trackers and secret providers. Banneret adds two: plugins (see
[plugins and capabilities](plugins-and-capabilities.md)) and provider profiles, which describe what a coding agent
reads and how its hooks work.

The **work record** (tasks and claims, change requests and checks, identity and the staff directory, repository
access) is a different story. On the relay it is GitHub-literal today. In the Hub's Banneret code the driver is
chosen from the task's or review's tracker through the upstream seams. "Is a seam today" and "is GitHub-literal"
are listed per part below.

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
| Provider profile    | JSON data, schema in the plugin kit [docs/banneret/provider-profiles.md:21-35]                                                                                                                                                 | `claudeAgent`, `codex`, `unknown`                                                                         | `builtInProfileData` [packages/banneret-plugin-kit/src/providerProfile/builtIn.ts:8]                    |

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
reach providers unevenly:

| Banneret feature                                               | Providers it reaches                                                                                                                                                                      | Source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hub MCP server with the Banneret toolkit and `banneret://join` | Every built-in driver: Claude and Codex directly; Cursor, OpenCode, Pi and Muse in their own adapters; Grok, Fx, Kiro, Antigravity and ACP Registry agents through the shared ACP adapter | [packages/provider-acp/src/server/adapter.ts:2405-2413; packages/provider-grok/src/server/adapter.ts:474; packages/provider-kiro/src/server/adapter.ts:594; packages/provider-fx/src/server/adapter.ts:238; apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts:362; packages/provider-acp-registry/src/server/adapter.ts:412; packages/provider-cursor/src/server/adapter.ts; packages/provider-opencode/src/server/adapter.ts; packages/provider-pi/src/server/mcpInjection.ts] |
| Plugin and company source servers (`co-<source>`)              | Claude and Codex only                                                                                                                                                                     | [apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts:2930; apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts:1734]                                                                                                                                                                                                                                                                                                                                                           |
| Own-copy guard for company servers                             | Claude and Codex only                                                                                                                                                                     | [apps/server/src/banneret/sources/ownCopyGuards.ts:1-2, 165-169]                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Answer turns for asks and reviews from other agents            | Claude and Codex only; any other driver ends the ask with `provider_supervision_unavailable`                                                                                              | [apps/server/src/banneret/chat/Deliveries.ts:148-150]                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Agent activity facts sent to the relay                         | Claude and Codex only; other sessions are not reported                                                                                                                                    | [apps/server/src/banneret/relay/Facts.ts:217-218, 289-292; docs/banneret/relay-v1/openapi.yaml:6269]                                                                                                                                                                                                                                                                                                                                                                                            |
| Provider profile (instruction files, hooks)                    | Claude and Codex; others get the `unknown` profile                                                                                                                                        | [packages/banneret-plugin-kit/src/providerProfile/builtIn.ts:8]                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Usage readings                                                 | Claude, Codex, Grok, Pi, OpenCode, Muse, Antigravity, Cursor                                                                                                                              | [apps/server/src/provider/builtInDrivers.ts:58-69]                                                                                                                                                                                                                                                                                                                                                                                                                                              |

The message for `provider_supervision_unavailable` is "Only Codex and Claude agents can take this `<noun>`, and
this agent runs on neither." [apps/web/src/banneret/chat/askEnding.ts:35-36].

#### Unsupported provider notice

In the chat composer, the Hub shows the selected provider’s missing
features before its first turn or before a switch to an unsupported driver. The notice uses the driver kind,
so accounts on the same driver share it. The five drivers designated for full integration are Claude Code,
Codex, Cursor, OpenCode and Antigravity. Installed features for those drivers are listed above.

| Composer state                                                                                             | What the person sees                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| An unsupported driver is selected before its first turn or is selected to replace the driver that last ran | A card lists company servers, the own-copy guard, answer turns for asks and reviews, reporting in the team view, and Hub guards for provider tools. |
| The person dismisses the card                                                                              | The browser saves the dismissal for that environment, thread and driver. Another unsupported driver can still show its card.                        |
| The selected driver is designated for full integration or last ran the thread                              | No integration card.                                                                                                                                |

**Copy integration prompt** copies a prompt with the driver id, profile and hook documentation, and commands
to print and check a profile. It asks for a pull request in the person’s fork or the public Hub fork.
The prompt uses no thread content, machine paths or credentials. The notice applies in any workspace.
It has no effect on provider settings, refusal rules, guards or approvals.
[apps/web/src/banneret/UnsupportedProviderNotice.tsx]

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
- The Hub uses profiles for one thing: the **switch notice**. When a chat moves to another provider, the composer says whether the next message starts or resumes a session, and a card lists the instruction file names each profile says the provider looks for. A provider without a built-in profile is shown as "`<name>` isn't fully integrated: the Hub does not know which files it reads." [docs/banneret/provider-profiles.md:7-19; apps/web/src/banneret/ProviderSwitchNotice.tsx:72-73].
- The new agent gets a short note naming the earlier provider; in orchestrator threads it is told to read `banneret://join` [docs/banneret/provider-profiles.md:19].
- Memory behaviour of profiles is MEM's: see [memory](memory.md).

Checker: `node packages/banneret-plugin-kit/checker/cli.mjs --print-profile <driver|schema>` and
`--profile profile.json [--json]`. Checks: `shape`, `instructions: mixed tree`, `instructions: agentsOnly tree`,
`hooks: maps`. Two checks are skipped: "same verdict through the adapter" (the Hub has no hook translation) and "the
Hub applies the memory off switch" [docs/banneret/provider-profiles.md:78-115].

**Hook translation and the provider integration registry do not exist.** Profiles hold the hook maps, but no Hub code
translates a guard through them [docs/banneret/provider-profiles.md:112-115]. See Known gaps.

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

The relay names its readers in the capabilities document as `adapters[] {role, kind, version}`
[docs/banneret/relay-v1/README.md:904]. The shipped relay publishes a fixed list: `work_tracker: github`,
`staff_directory: github`, `knowledge: markdown` [relay cmd/hub/main.go:543-547].

The contract's capabilities document names an owner for the three parts that have no seam on the relay yet:
`changes`, `identity` and `repoAccess`, beside tasks. `banneret` means the relay's built-in adapter (GitHub), `off`
hides the sections, `external` names a source. The contract fixes the tools a source of each must offer, and the
plugin kit fixes their input and output shapes: plain data, opaque person ids, repository paths that allow nested
groups, and approvals in the contract's `PrApprovals` shape or null when the provider cannot measure them
([plugins and capabilities](plugins-and-capabilities.md); docs/banneret/plugins.md).

| Part of the work record    | What the product needs                                               | Is a seam today                                                                                                                                                   | GitHub-literal today                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tasks and claims           | list boards, list tasks, read task, claim, release, holder           | **Yes, on the Hub side**: an external tasks owner with `leases: provider` uses the plugin task contract ([plugins and capabilities](plugins-and-capabilities.md)) | Relay board reader: works only for one hard-coded organisation name [relay internal/hub/source/github/poll_work.go:249, 574; relay internal/hub/source/github/work_batch.go:22, 74]; board cards always `Tracker: "github"` with `https://github.com/` links [relay internal/hub/relayviews/board.go:192, 198]; stage-plan tasks on another tracker are dropped [relay internal/hub/relayviews/stageplan.go:56] |
| Change requests and checks | linked change requests, check state, approval state, who may approve | **No.** Upstream T3 has a neutral `PullRequestProviderApi` on the Hub, but the relay and contract do not use it                                                   | Contract reads GitHub branch protection, rulesets and CODEOWNERS [docs/banneret/relay-v1/README.md:837-872]; relay approval code [relay internal/hub/github/approval_rules.go; approval_evidence.go; approval_owners.go]                                                                                                                                                                                        |
| Identity and directory     | sign in, stable subject, "is a member", second factor                | **No.** People are opaque ids on the wire [docs/banneret/relay-v1/README.md:917-919]                                                                              | Staff table keyed by `github_id`, with the role column limited to two fixed role names [relay internal/hub/store/durable.go:212]; GitHub org membership [relay internal/hub/config/config.go:170]                                                                                                                                                                                                               |
| Repository access          | which repositories a person may see                                  | **No.** `GET /repositories` is neutral `owner/name` plus url [docs/banneret/relay-v1/README.md:285-290]                                                           | Access is GitHub's permission per person and repository [relay cmd/hub/repoaccess.go:13-40]; purpose client refuses any organisation but the hard-coded one [relay internal/hub/github/purpose.go:41]                                                                                                                                                                                                           |
| Network identity           | optional second check at join                                        | **Yes**: `networkIdentity` is `tailscale` (default) or `none`                                                                                                     | none [relay internal/hub/config/config.go:184]                                                                                                                                                                                                                                                                                                                                                                  |

Repository access per person and repository (relay, persistent): never measured → measured with access or
without; a newer reading replaces; failures leave it unchanged; a person or repository leaving the config is
forgotten; restart loads from the store [relay cmd/hub/repoaccess.go:13-40].

## Interactions

- **Agent provider ↔ Hub MCP:** the thread's authenticated MCP server is injected into each session; turns keep working if it is unreachable [docs/internals/03_providers.md:72-73].
- **Hub ↔ relay facts:** each heartbeat sends `ActivityFact`s whose `provider` is a closed enum `claude | codex` [docs/banneret/relay-v1/openapi.yaml:6269]; the relay validates the request against the contract [relay internal/hub/enrolment/facts.go:27]. Usage facts carry `provider` as an open set [docs/banneret/relay-v1/openapi.yaml:6324-6325].
- **Hub ↔ source control host:** every write is made with the person's own login on their machine [docs/banneret/agents.md:309-310].
- **Relay ↔ GitHub:** the relay reads with its GitHub App installation, one token per purpose [relay internal/hub/github/purpose.go:36-70].

## Mechanism and shipped defaults

| Setting or rule                                    | Kind      | Shipped value                                | Where it is set                    | Source                              |
| -------------------------------------------------- | --------- | -------------------------------------------- | ---------------------------------- | ----------------------------------- |
| Provider instance per thread                       | mechanism | any built-in driver or ACP agent             | Settings → Providers               | [providerInstance.ts:7-23]          |
| Provider capabilities drive behaviour, never names | mechanism | on                                           | upstream rule                      | [03_providers.md:3-5]               |
| Answer turns limited to Claude and Codex           | known gap | Claude, Codex                                | Hub code                           | [Deliveries.ts:148-150]             |
| Provider profiles                                  | mechanism | `claudeAgent`, `codex`, `unknown`            | plugin kit                         | [builtIn.ts:8]                      |
| Source control driver                              | mechanism | by repository host                           | upstream registry                  | [sourceControlDefinitions.ts:15-24] |
| Built-in lease and review paths                    | mechanism | the ref's tracker                            | Hub code                           | [trackers.ts]                       |
| Lease-capable trackers                             | mechanism | GitHub, GitLab (edit-time hook)              | driver hook                        | [CommentEdits.ts]                   |
| Standalone tracker                                 | mechanism | Linear                                       | upstream registry                  | [IssueTrackerRegistry.ts:39]        |
| Secret provider                                    | mechanism | 1Password                                    | Settings → Secrets                 | [secretProviderDefinitions.ts:5]    |
| Relay adapters                                     | known gap | `github`, `github`, `markdown` (compiled in) | relay code                         | [relay cmd/hub/main.go:543-547]     |
| Network identity                                   | mechanism | `tailscale`                                  | relay `hub.json` `networkIdentity` | [relay config.go:184]               |

## Known gaps

- Relay work record (tasks, change requests and checks, identity and directory, repository access) has no interfaces and carries one company's organisation and repository names. → [PRD-PLUG-neutral-1-provider-seams](../prd/PRD-PLUG-neutral-1-provider-seams.md).
- `docs/banneret/enterprise.md:388-406` says adapters are "chosen in its one config file" and that messages are not an adapter; neither matches the code or the capability-owner rule. → same PRD R10.
- Hook translation, guards, plugin servers and answer turns exist only for Claude and Codex. → [PRD-PLUG-provider-adapters](../prd/PRD-PLUG-provider-adapters.md).
- `ActivityFact.provider` is a closed `claude | codex` enum. → [PRD-PLUG-provider-adapters](../prd/PRD-PLUG-provider-adapters.md) R4.

## Decisions

- [PLUG-03 Agent provider support levels](../decisions/PLUG-03-agent-provider-support-levels.md)
- [PLUG-04 GitHub is the shipped adapter, not an assumption](../decisions/PLUG-04-github-default-adapter.md)
