# Banneret features in Settings

- **Status:** draft. The mockup direction is approved. The [UI map](../map/ui-layout.md#workspace-feature-switches) covers the workspace controls. Slice 3 delivers company locks and policy refresh in the Hub and fake relay. The reference relay still needs to publish and enforce the optional contract.
- **Folds into:** UI layout, Workspaces and joining, Relay, Relay data and configuration, and the feature pages below.

## Mockup direction

Approved by the approver on 2026-12-02.

Settings groups the main switches under Orchestrators, Memory, Agent setup sync, Tasks and leases, Asks, Pause,
Team office, Today, Pinned chats, Provider integrations, and More. More covers the remaining features. Each
group has a main switch, with finer controls collapsed initially. The page uses the app's light or dark theme.

Personal offers Pause as a local control. Offer Today in Personal only if the existing implementation can show
the person's own agents across their linked machines without a relay. Otherwise show a disabled switch and
explain the relay dependency.

**Agent decision.** Today is disabled in Personal. The workspace view and refresh require a configured
Enterprise feed, and the service reads the Today blocks from the relay. The linked-machine thread store does
not supply those blocks. See [TodayPage](../../../apps/web/src/banneret/TodayPage.tsx),
[useEnterpriseFeed](../../../apps/web/src/banneret/useEnterpriseFeed.ts) and
[RelayFeed](../../../apps/server/src/banneret/relay/RelayFeed.ts).

## Feature boundary

The [Hub map](../INDEX.md#the-map) describes shipped behaviour. The workspace controls cover
Banneret's sidebar entries, thread actions and feature settings. Built-in agent providers, source
control and ordinary thread actions belong to their existing Settings categories.

## Delivery coverage

- **Slice 1.** Orchestrators, Pause, Team office, Today and Pinned chats use saved workspace choices.
- **Slice 2.** Adds Memory, Tasks and leases, Asks, Provider integrations and the finer workspace controls.
  Agent setup sync appears off with an explanation until the feature is built.
- **Slice 3 delivered.** The Hub applies company locks and refreshes policy through signed capabilities. The fake relay implements the contract.
- **Cross-cutting requirements.** Effective choices across clients,
  and enforcement across agents, plugins, scheduled work, subscriptions and retries. Preserve saved
  choices and feature data through disable, restart and re-enable.

## Requirements

1. **R1. One category with grouped switches.** Add **Settings → Banneret** using the existing Settings
   layout. Show which workspace is being edited and let the person select Personal or another workspace.
   Give each group a labelled on/off switch and a one-line explanation. Put finer switches inside their groups. Keep the switch visible when the feature
   is off. Detailed preferences live behind their feature and appear when available. Move any existing enable
   control for the same feature to this category and send its Settings search results to the new row.
2. **R2. One effective state.** Save each preference under the stable workspace ID and member identity in the local
   service. Clients on that service see the same value after a restart. Personal has a separate local record and never
   consults a relay. For a company, use the relay's locked value when present, then the saved member choice,
   then the feature's default. An on value also requires the feature's scope, prerequisites, relay support and
   permissions. An on value grants no permission and gives no consent to optional actions.
3. **R3. Hide an off feature.** Remove its sidebar rows, tabs, menus, header buttons, palette entries, keyboard
   shortcuts, notifications, and feature-specific Settings panels. Close any open feature panel and return an
   invalidated page or saved tab to the workspace's normal landing view. A direct link gives a short explanation
   and, for an editable choice, a link to its Banneret setting. In Settings, show the effective state. A blocked
   switch is disabled with the prerequisite or scope reason. A company lock shows **Locked by your company**.
   Where both apply, show both reasons. Preserve the member's prior choice through dependency and policy changes.
4. **R4. Stop the work at its owner.** Apply effective state in the local service for each workspace and feature,
   including when a client is closed. Refuse new feature work and stop its schedules, watchers, polling, retries,
   and relay or plugin subscriptions. Shared connections stay active only for their remaining consumers.
   Stop an in-progress operation at a safe boundary and reconcile any write whose result is uncertain before allowing
   a retry. Preserve threads, notes, pins, preferences, queue records and remote data. Ordinary turns the person
   started can finish. While lease renewal is stopped, outstanding leases follow their normal expiry rules.
   Resume from the saved state without starting the same job twice or dispatching stale deliveries. Recheck the permission, scope and
   current validity of queued work before dispatch. One member's choice affects that member's Hub work.
5. **R5. Enforce availability for agents.** Agent instructions, advertised MCP tools and resources, and scheduled
   entry points reflect the workspace that owns the thread or job. Omit an unavailable feature from discovery.
   Reject a stale or directly invoked tool or RPC with a stable `feature_unavailable` reason before it reads
   feature data, writes, or contacts a provider. Apply the same rule to the built-in implementation and to a plugin
   acting on the feature's behalf. Resolve workspace from the local service's thread or job record.
6. **R6. Carry company locks as optional capabilities fields.** Ship the contract below. The relay owns its configuration
   and membership checks. The local service applies it consistently to member UI, background jobs and feature calls.
   Member edits cannot override a company lock. Removing a lock reveals the member's saved choice or default.
7. **R7. Keep Personal memory local.** With Orchestrators and Memory on in Personal, a designated orchestrator
   can use local notes, the memory strip, and reminder and review flows with no company join, relay URL or network
   service. The [onboarding slice in PR #271](https://github.com/CoreosG/banneret-hub/pull/271) proves the
   no-relay access boundary in [personalMemory.test.ts](../../../apps/server/src/banneret/memory/personalMemory.test.ts).
   The [memory map](../map/memory.md#the-store) records the local SQLite store. Prove the full off/on round trip
   in this feature. Turning Memory off suspends Banneret's use of notes and copies and restores the provider's
   normal learned-memory behaviour for new sessions. Keep provider instructions and the saved memory mode.
   Keep the existing opt-in for exposing Banneret notes to agents, separately from availability of the local
   review surface. The Memory switch is the outer control for both.
8. **R8. Keep workspace and safety controls reachable.** The workspace selector, company join and sign-in needed
   to reach Settings, relay policy refresh, and machine/service lifecycle and update controls are the settings
   infrastructure. Safety limits, access checks, identity, active administrative pauses, and the ordinary
   turn-stop action still apply. The Pause switch controls the optional Hub controls for pausing future work and
   stopping all turns. If an existing pause still applies, show it in Settings and give the authorised owner a
   Resume action there until the pause is cleared. Keep the administrative control for clearing an active company pause.

### Feature inventory and dependencies

Each row names one switch and its explanation. Prerequisites apply to the affected surfaces. A partial dependency
removes only the actions that need it. Keep the underlying record and the feature's preference in either case.

| Feature and stable key                            | Explanation in Settings                                          | Availability and off behaviour                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Orchestrators · `orchestrators`                   | Designate agents to coordinate work in this workspace.           | Hide the setup card, main sidebar row, designation controls, markers, header actions and ⌘K results. Keep designation and ordinary threads. Suspend automatic routing to orchestrators and remove Take paths that require one. [Orchestrators](../map/orchestrators.md)                                                                                                                                       |
| Memory · `memory`                                 | Keep notes and corrections for your agents.                      | In Personal the orchestrator memory surfaces require Orchestrators. Hide the strip, composer, review cards and memory settings. Stop context injection, reminder and correction watchers, reviews and copy jobs. Keep the Skills catalog available. Skill proposals that use the note store are unavailable. [Memory](../map/memory.md), [Memory copies and knowledge](../map/memory-copies-and-knowledge.md) |
| Agent setup sync · `agentSetupSync`               | Share selected agent settings between providers on this machine. | The row opens the selected machine’s dedicated setup sync page. Global and project scopes have independent opt-ins and preview, undo, and hook approval controls. [Issue #287](https://github.com/CoreosG/banneret-hub/issues/287)                                                                                                                                                                            |
| Tasks and leases · `tasksAndLeases`               | Link, claim, and release work from your work tracker.            | Requires an available tracker. A direct tracker adapter also needs Provider integrations. A plugin owner needs Plugins. Hide Task panels, Take and Release everywhere, including cards, issue links and agent actions. Stop task work and lease renewal. Task-linked chat actions disappear. [Tasks and leases](../map/tasks-and-leases.md)                                                                   |
| Boards · `boards`                                 | Browse the workspace's work on its boards.                       | Requires a board source. Off hides Board and stops board-only loading. Board cards can stay visible when Tasks and leases is off, without task and lease actions. [Boards and maps](../map/boards-and-maps.md)                                                                                                                                                                                                |
| Maps · `maps`                                     | See how stages of work fit together.                             | Requires a map source. Off hides the Map and its stage lookups. [Boards and maps](../map/boards-and-maps.md)                                                                                                                                                                                                                                                                                                  |
| Today · `today`                                   | See what is happening in the workspace today.                    | Requires the relay's Today section. Hide the page and stop its refreshes. Omit blocks whose source feature is off. [Today](../map/today-and-needs-you.md)                                                                                                                                                                                                                                                     |
| Needs you · `needsYou`                            | See work that needs your attention.                              | Requires an available source. Hide the page, count and notices, and stop their refreshes. Omit items owned by a disabled source feature. [Needs you](../map/today-and-needs-you.md)                                                                                                                                                                                                                           |
| Feed · `feed`                                     | Browse recent workspace events.                                  | Requires the relay's Feed section. Hide Feed and Graveyard, and stop feed-only refreshes and delivery. Omit events owned by a disabled source feature. [Feed](../map/today-and-needs-you.md)                                                                                                                                                                                                                  |
| Provider integrations · `providerIntegrations`    | Connect Banneret to trackers and other workspace services.       | Hide Hub tracker and company source sign-ins and actions. Stop Hub adapter sync and calls. Built-in agent providers, source control, and upstream integrations remain available. A board or map served by the relay can still be read. [Providers](../map/providers.md)                                                                                                                                       |
| Team chat · `teamChat`                            | Read and send messages in workspace chats.                       | Requires company chat or its enabled owner. Hide All chats, chat tabs, DMs and channel actions. Stop chat sync, subscriptions, notifications and automatic wakes. [Chat](../map/chat.md)                                                                                                                                                                                                                      |
| Pinned chats · `pinnedChats`                      | Keep selected workspace chats in the sidebar.                    | Requires Team chat. Hide the pinned sidebar rows, pins view and pinning actions everywhere. Keep saved pins and ordinary chats. This switch is for company chat pins. [Chat](../map/chat.md)                                                                                                                                                                                                                  |
| Asks · `asks`                                     | Let agents send questions through workspace chat.                | Requires Team chat. Remove ask creation, incoming ask actions, consent prompts and auto-answer work. Keep ordinary replies and stored asks. [Asks, hand-offs and reviews](../map/asks-handoffs-reviews.md)                                                                                                                                                                                                    |
| Hand-offs · `handoffs`                            | Let agents pass work to one another.                             | Requires Team chat and Tasks and leases. Hide hand-off actions and stop automatic acceptance. Auto-accept also requires Asks. [Asks, hand-offs and reviews](../map/asks-handoffs-reviews.md)                                                                                                                                                                                                                  |
| Review requests · `reviewRequests`                | Let agents request a review through workspace chat.              | Requires Team chat and Asks. Hide requests and stop Hub review delivery. Provider-side reviews remain available. [Asks, hand-offs and reviews](../map/asks-handoffs-reviews.md)                                                                                                                                                                                                                               |
| Pause · `pause`                                   | Show controls to pause automatic work or stop running turns.     | Offer where Pause is supported. Remove its status controls, header actions and palette entries outside Settings, subject to R8. [Safety](../map/safety.md#pause-and-stop-all)                                                                                                                                                                                                                                 |
| Team office · `teamOffice`                        | See your team and the office features the company offers.        | Requires the Team section. Hide Team and stop office-only events and presence updates. Preserve the four existing relay opt-ins and personal sharing choices. [Team and office](../map/team-and-office.md)                                                                                                                                                                                                    |
| Shared machines · `sharedMachines`                | Use machines your company makes available for extra work.        | Requires Pool. Hide Pool, Offer a machine and sandbox actions. Stop new requests and reporting dedicated to this feature. Existing seats and sandboxes follow the relay and host's expiry and cleanup rules. [Pool and shared machines](../map/pool-and-shared-machines.md)                                                                                                                                   |
| Skills · `skills`                                 | Give agents the workspace's Banneret skills.                     | Hide the Banneret skill catalog and proposals, and stop serving its skills and refreshing the catalog. Proposing a skill also requires Memory. Local provider skills and instruction files stay available. [Skills and instructions](../map/skills-and-instructions.md)                                                                                                                                       |
| Knowledge search · `knowledgeSearch`              | Search the knowledge sources set up for this workspace.          | Hide the knowledge browser and stop its search tools and queries. Other company search results can remain. [Memory copies and knowledge](../map/memory-copies-and-knowledge.md)                                                                                                                                                                                                                               |
| Plugins · `plugins`                               | Use extra services that provide Banneret features.               | Hide Banneret plugin settings and stop their tools, calls and refreshes. A feature owned by an unavailable plugin becomes unavailable unless configuration already names another owner. Provider integrations must also be on for company source sign-ins. [Plugins and capabilities](../map/plugins-and-capabilities.md)                                                                                     |
| Workspace tabs · `workspaceTabs`                  | Offer a tab for each workspace.                                  | Hide the Workspaces tab mode in this workspace and use Chats mode here. Keep the saved appearance preference and the workspace selector. [UI layout](../map/ui-layout.md#tabs-show-workspaces)                                                                                                                                                                                                                |
| Move and copy threads · `threadTransfer`          | Move or copy a thread between supported projects.                | Hide the Banneret actions. Require availability for both source and destination for a transfer between workspaces. Orchestrator designation remains subject to its own switch. [Orchestrators](../map/orchestrators.md)                                                                                                                                                                                       |
| Worktree housekeeping · `worktreeHousekeeping`    | Check worktree disk use and offer Hub cleanup options.           | Hide Hub disk and cleanup controls and stop cleanup jobs for that workspace. Keep ordinary worktree actions. The data-loss guard still protects automatic removal. [Machines and environments](../map/machines-and-environments.md#worktrees)                                                                                                                                                                 |
| Company search · `companySearch`                  | Find people and work in your company workspace.                  | Hide company-wide search and its palette entry. Search results from other surfaces respect their own feature availability. Ordinary thread and project search stay available. [UI layout](../map/ui-layout.md#company-search-and-palette)                                                                                                                                                                     |
| Ports panel · `portsPanel`                        | Find ports listening on a connected machine.                     | Hide the Ports panel and its palette entry. Stop port discovery for the panel. Keep upstream port forwarding available. [Ports](../../banneret/enterprise.md#ports-file-transfer-and-save-as)                                                                                                                                                                                                                 |
| Workspace file transfer · `workspaceFileTransfer` | Upload and download files in a connected workspace.              | Hide Hub transfer and Save As actions. Refuse new transfers and let committed transfers finish safely. Keep files and ordinary provider access to them. [File transfer](../../banneret/enterprise.md#ports-file-transfer-and-save-as)                                                                                                                                                                         |
| Health · `health`                                 | See health notices from sources your company enables.            | Requires relay opt-in. Hide the health block and alerts and stop health-only refreshes and delivery. Keep Today available. [Today](../map/today-and-needs-you.md)                                                                                                                                                                                                                                             |
| Usage display · `usageDisplay`                    | See usage information shared in your company workspace.          | Requires relay opt-in. Hide the company usage views and stop their collection and reporting from this workspace. Keep provider-local usage controls. [Team and office](../map/team-and-office.md)                                                                                                                                                                                                             |

The Pool page, source sign-ins, worktree disk rows and thread transfer actions are also present in
[the web fork](../../../apps/web/src/banneret). The runtime seams include
[workspace and relay RPCs](../../../apps/server/src/banneret/rpcAggregates.ts),
[ChatSync](../../../apps/server/src/banneret/relay/ChatSync.ts),
[the memory watcher](../../../apps/server/src/banneret/memory/watcher.ts), and
[the worktree janitor](../../../apps/server/src/banneret/worktrees/Janitor.ts).
Machine-wide lifecycle, update transport, joining a company, company administration and cross-workspace navigation belong
to the app shell or authority that provides the feature. They stay reachable when all workspace switches are off.
The existing relay controls for chat, office subfeatures, health, usage and outside access retain their consent
and configuration boundaries. Turning on a Hub switch never turns those on.

### Relay contract proposal

Extend the signed enrolled response to [`GET /capabilities`](../../banneret/relay-v1/openapi.yaml) with two optional
members:

- `featureSwitchLocks: true` advertises lock support.
- `workflow.featureLocks` is an optional object keyed by the stable feature keys above. Each value has one required
  boolean field, `enabled`. For example, `"featureLocks": { "orchestrators": { "enabled": true } }` locks
  Orchestrators on for members of this workspace. Only company configuration supplies values.

A missing or false capability means no locks are supplied. A supported response with an absent or empty lock
object means no locks. Ignore unrecognised keys. For a known key with a malformed value, treat the policy document
as unreadable and retain its last valid state. A locked on value still requires prerequisites and
permissions. Anonymous responses omit both members. Each company membership has its own policy snapshot. After this
capability is advertised, keep the last valid snapshot on a failed refresh or during disconnection. If no valid
snapshot is available for that supported workspace, suspend feature work there until the policy can be read. Clear a
lock only after a successful authoritative read or removal of that workspace's membership. Personal is independent.

**Workspace file transfer is locked only on company machines.** A company's `workspaceFileTransfer` lock covers
only machines the company provides. The relay contract marks those as pool hosts: a Hub started with
`BANNERET_POOL_HOST_ID`. On the person's own machines (their PC, Mac or own development box) the lock never
applies, even to a company project; there, as in Personal and Solo, only the person's own switch counts. The
company machine refuses at signing and at use; the person's own switch hides the actions. A company does not
control what a person does with their own devices, as with thread moves.

A malformed `BANNERET_POOL_HOST_ID` stops the Hub at startup, so a company machine never runs as a person's own.

Agent decision, pending review: on a company machine, the lock of the company that provides it covers every
file, in any project or none, so a copied company file stays locked. That company is the joined company whose
relay lists the machine in its pool. If none or several do, files are refused.

Agent decision, pending review: the lock covers text previews as well as downloads, and a locked file answers
differently from a missing one, so a viewer can say why.

Agent decision, pending review: the lock covers content search and diffs. A search is refused whole when any
file under the searched folder is locked. A review, thread or pull request diff is refused whole when any file
in its repository is locked. Neither is filtered, so a result is never partial without saying so.

Agent decision, pending review: the lock covers the Hub's MCP tools that return file contents, search results
or diffs, for the machine's own agents as well as outside clients, and refuses the whole result.

Agent decision, pending review: in thread history the lock covers diffs, commands, file searches and tool calls.
Messages stay readable even when they quote a file, so agents can still follow each other's work.

Agent decision, pending review: the app's own timeline is not refused. It keeps every row and leaves out diffs,
command output, matching lines and tool results, with a line of text where output was. Command lines and one-line
tool arguments stay, so a person can still see what the agent did.

Agent decision, pending review: the lock does not stop a terminal or an agent on a company machine from reading
a file with its own tools. Keeping those away from files is the sandbox's job.

The relay must ship configuration validation, the enrolled capabilities flag and fields, member-scoped delivery,
and a policy refresh when the configuration changes. Lock changes must bump the capabilities version and ETag
and send `capabilities.changed`. The relay also enforces company-locked off features on its member-facing
operations where it serves them. Publish the optional fields and examples in the relay README, OpenAPI and
client schemas. Add the configuration and invalidation cases to the fake relay and its conformance suite. This
uses optional additions to the existing capabilities document and stream.

### Effective states

| State       | Entry                                                                                         | Exit and restart                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| On          | An on choice, default or lock resolves with all prerequisites.                                | Stop work on a switch, policy or prerequisite change. Restart only after resolving the saved choice and policy.             |
| Off         | An off choice, default or lock resolves.                                                      | Preserve data and the member's choice. Restore availability when the resolved value turns on and prerequisites are present. |
| Unavailable | A prerequisite is absent or advertised company policy is unreadable without a valid snapshot. | Suspend feature work, show the reason in Settings, and resolve again when the prerequisite or policy is available.          |

## Acceptance criteria

1. At all six [UI-03 sizes](../decisions/UI-03-mockup-first-six-sizes.md), Settings → Banneret shows the main switches with finer controls collapsed. The workspace is visible. The locked state and dependency reason appear beside their switches.
   Keyboard users can reach and operate every editable switch. Only the settings panel scrolls.
2. Turn Orchestrators off in one workspace. Verify the setup card, main row, designation and header actions, and
   palette items disappear. Direct navigation gives the off reason. The thread and its history still open in the
   normal thread list. Re-enable and verify the same designation returns.
3. Turn Tasks and leases off while a board is open and a lease is held. Take and Release disappear from all
   surfaces. No new or renewal writes occur and the tracker applies natural expiry. Re-enable without re-claiming
   automatically. Turn Team chat off and on to verify that the dependent Asks and Pinned chats choices return.
4. Disable a feature during active work and restart the service. Observe no new jobs, watchers, subscriptions,
   feature notifications or upstream calls for its workspace. Another workspace and surviving shared consumers
   continue. Enable it and verify preserved data and one resumed worker. Exercise an in-flight write and a queued
   delivery that has become invalid.
5. For a thread whose feature is off, confirm MCP discovery omits it. A cached tool name and a direct RPC request
   return `feature_unavailable` without side effects. Run the same case through a configured plugin and a scheduled
   invocation. Changing the workspace in the UI does not change policy for an already running thread.
6. Choose different values in Personal and two company workspaces. Restart and reconnect web and desktop clients.
   Verify each workspace's values. In a phone browser, verify the same effective state and entry-point
   removal. Confirm upstream settings and features still work with every Banneret switch off.
7. Add, change and remove locks through a relay config change. Verify the UI, worker and request enforcement follow
   the signed snapshot, even with no settings page open. Verify the saved choice returns when a lock is removed.
   Test a relay without lock support, empty locks, unrecognised keys, malformed policy and network loss. Personal
   should continue to use local choices throughout.
8. With no relay and a designated Personal orchestrator, save and confirm a local note. Opt in to agent access. Verify the note appears
   in review, is available to the agent, and survives a restart. Turn Memory off and check that tools, prompt
   additions and background work stop. Turn it back on and verify the same note and its review state return without network calls.
9. Verify an existing workspace starts with the proposed defaults, retains previously opted-in choices, and gets
   no new consent or data copies. With Pause off, verify that an active administrative pause still blocks automatic
   work, the authorised owner can clear it, and the ordinary thread stop action still works.

## Mechanism vs default

- **Mechanism.** A workspace preference, availability checks shared by every entry point, and optional company
  locks. Company values are delivered by each relay's configuration.
- **Agent decision — defaults.** For existing users, default switches to on where the capability already applies.
  Keep existing off choices. Existing opt-ins start off until the person or company has opted in, including agent
  setup sync and the relay opt-ins in [RELAY-05](../decisions/RELAY-05-opt-in-features-safety-on.md). The same
  defaults apply to a new workspace without saved values. Basis: keep the experience people already use and
  preserve explicit consent. Shared machines, Team chat and the office's optional features still require relay
  enablement. Feature switches never enable Banneret-only memory or start a memory copy.

## Open points

The proposed behaviour records stated intent pending approval. The following agent decisions are part of the draft.

- Store each member's workspace choices on the local service and leave cross-machine preference sync out of scope.
  Basis: the service can enforce them with no client connected and Personal can remain local.
- Use the feature boundaries, partial dependencies and safety exceptions above. Basis: several views can still
  show useful data when their optional actions are off, and existing guards continue to protect work. Upstream
  forwarding stays available when the fork-only Ports panel is off.
- Use signed capabilities for locks and retain the last valid policy during a failed refresh. Basis: this reuses
  the relay's enrolled policy and invalidation path. Confirm the field names and refresh cases with the relay
  implementation.
- Use the existing Settings shell, a labelled workspace selector, and reasons beside affected switches.
  [Six-size mockup](../mockups/banneret-features/index.html).

## Related memory work

The [local Personal memory layer](../map/memory.md#personal) is available without a relay or login.
[#202](https://github.com/CoreosG/banneret-hub/issues/202) adds the optional Banneret-only mode, subject to parity. [#205](https://github.com/CoreosG/banneret-hub/issues/205)
adds an opt-in relay copy and extends Git copies to other remotes with privacy checks. [#182](https://github.com/CoreosG/banneret-hub/issues/182) adds recovery-phrase
encryption for copies. All remain subject to the Memory switch. A copy provider has no role in opening local
Personal notes.

## Map pages

- [UI layout](../map/ui-layout.md) and [Workspaces and joining](../map/workspaces-and-enrolment.md) for Settings,
  scope, defaults and state.
- [Relay](../map/relay.md) and [Relay data and configuration](../map/relay-data-and-config.md) for the lock contract.
- [Orchestrators](../map/orchestrators.md), [Memory](../map/memory.md),
  [Memory copies and knowledge](../map/memory-copies-and-knowledge.md), and
  [Skills and instructions](../map/skills-and-instructions.md) for thread, memory and setup behaviour.
- [Tasks and leases](../map/tasks-and-leases.md), [Boards and maps](../map/boards-and-maps.md),
  [Today, Needs you and Feed](../map/today-and-needs-you.md), [Providers](../map/providers.md), and
  [Plugins and capabilities](../map/plugins-and-capabilities.md) for work, sources and tooling.
- [Chat](../map/chat.md), [Asks, hand-offs and reviews](../map/asks-handoffs-reviews.md), [Safety](../map/safety.md),
  [Team and office](../map/team-and-office.md), [Pool and shared machines](../map/pool-and-shared-machines.md), and
  [Machines and environments](../map/machines-and-environments.md) for dependent surfaces and work.
