# Upstream sync plan, December 2026

**Status:** Plan · 2026-12-10. The owner took the agent recommendations listed in section 10 on
2026-12-10, with one change: there is no wait for stable v0.1.16, and Stages 1 and 2 run back to back to
current upstream `main`. Choices with no agent recommendation stay open and are marked as such.

This plan covers bringing upstream T3 Code (`pingdotgg/t3code`, branch `main`) into Banneret Hub. It
does not perform the merge. It measures the merge, gives a verdict on each place where upstream and
the fork now overlap, and proposes stages, test gates and a cadence.

Measured on 2026-12-10 against fork `main` `4a22d29428` and upstream `main` `1871d4f075`.

## 1. The finding that shapes everything: the real base is v0.1.14

The fork's last sync, "sync upstream T3 Code v0.1.14" (fork PR #400), was **squash-merged**. Its commit
has one parent, so git never recorded that v0.1.14 was merged. Git still treats the v0.1.13 point,
`bc0f04da94` (2026-11-26), as the merge-base, although the fork's files already contain v0.1.14.

| Measure                                               | From `bc0f04da94` (what git sees) | From v0.1.14 (what the fork actually contains) |
| ----------------------------------------------------- | --------------------------------- | ---------------------------------------------- |
| Upstream commits not yet in the fork                  | 3,889                             | **1,208**                                      |
| Of those, `feat`, `refactor` or `perf`                | 244                               | **114**                                        |
| Files in conflict on a trial merge of upstream `main` | **1,341**                         | **33** (44 conflict hunks)                     |

The second column is the real work. The difference is the 2,681 commits up to v0.1.14 that #400 already
brought in, without git knowing it.

Two more effects of the squash:

- The daily sync job (`banneret-sync.yml`) has failed on every run since upstream tagged v0.1.15 (runs
  on 2026-12-08 and 2026-12-09). It tries the merge from the stale base. The job also fails on a
  partial-clone fetch ("not our ref") and on upstream's removed `.repos/alchemy-effect` submodules.
- `scripts/banneret/UPSTREAM_TAG` says `v0.1.14`, which is true of the content but not of the history.

**Agent recommendation:** before any real merge, record v0.1.14 as merged with an "ours" merge (Stage 0
below). It changes no file and brings the conflict count from 1,341 down to 33. Sync PRs must from then
on land as **merge commits, never squash** (the repository allows all three merge styles today).

## 2. How big the fork's own layer is

| Measure (fork `main` against v0.1.14)                      | Value                                                                                               |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Upstream files the fork edits                              | 266 (1,917 lines changed in total)                                                                  |
| The same, counted by `scripts/banneret/hook-budget.mjs`    | 216 files, 1,461 lines (it leaves out brand assets, generated files, fork workflows and lock files) |
| Fork-owned files added                                     | 1,924 (about 379,000 lines)                                                                         |
| Upstream files the fork deleted                            | 0                                                                                                   |
| Fork-edited files that upstream also changed since v0.1.14 | 133                                                                                                 |
| Add/add or rename conflicts on the trial merge             | 0                                                                                                   |

Most fork edits to upstream files are a few lines that call into `banneret/` code, as
`docs/banneret/maintaining.md` asks. That is why the conflict count is small. The larger risk is
behaviour: upstream code that now does something the fork's hooks do not expect.

## 3. Merge strategy

**Decided (owner took agent recommendation, 2026-12-10), with one change:** staged merges, one merge commit per stage, in this order. Stage 1 is the v0.1.15 tag; Stage 2 follows straight after, to current upstream `main` rather than a later tag.

Staging by area (cherry-picking MCP, then threads, and so on) is rejected. Cherry-picks do not record
history either, so every later sync would hit the same problem as #400. Upstream commits also cross
areas: thread groups (#51000) alone touch the orchestrator, MCP, hand-off, sidebar and contracts. A tag
is a state upstream tested and released, so each stage starts from a known-good upstream.

| Stage | What                                                                         | Upstream range            | Size                                                                                                        | Effort (one agent)        |
| ----- | ---------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------- |
| 0     | Record v0.1.14 as merged (`git merge -s ours v0.1.14`), and fix the sync job | none                      | 1 commit, no file change; workflow fix                                                                      | S (half a day)            |
| 1     | Merge stable v0.1.15                                                         | v0.1.14 → v0.1.15         | 523 commits, 86 feat/refactor/perf; **19 files, 22 conflict hunks**                                         | M–L (2–3 days)            |
| 2     | Merge current upstream `main`, straight after Stage 1                        | v0.1.15 → upstream `main` | 685 commits so far, 28 feat/refactor/perf; **25 files, 54 hunks or fewer**, measured against today's `main` | L (3–4 days)              |
| 3     | Adaptations: the "adapt ours on top" items in section 5, one PR each         | none                      | about 12 PRs, S to L each                                                                                   | about 10–15 days in total |

Notes on the sizes:

- Stage 2's hunk count is an upper bound. In the trial, stage 1's conflicts were settled by keeping the
  fork side, which leaves some of the same lines to conflict again.
- Upstream adds about 240 commits a day (1,208 in the five days after v0.1.14). Stage 2 grows until it
  runs.
- What each stage brings in from the overlap list:
  - **Stage 1:** #49448, #49797, #49799, #49354, #49772.
  - **Stage 2:** #51174, #51000, #51169, #49751, #51045, #51172, #50935, #49694, and the delegate
    counting fix #52489.

**Stage 2 target: decided (owner, 2026-12-10), changed from the agent recommendation.** No wait for
stable v0.1.16: Stages 1 and 2 run back to back, Stage 2 to current upstream `main` (pin the commit when
the stage starts). The agent had recommended waiting for the stable tag. Thread groups arrive with it, and
they are still an upstream Labs feature marked experimental.

### Conflicts found on the trial merges

| Stage 1 (v0.1.15): 19 files                                                                                                                                                                                                                                                                                                                                                                                               | Stage 2 (to today's `main`): 25 files                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `promptLinks/NewThreadLinkView.tsx` 2, `chat/MessagesTimeline.tsx` 2, `Sidebar.tsx` 2                                                                                                                                                                                                                                                                                                                                     | `settings/SettingsScopeSentence.tsx` 9, `Sidebar.tsx` 7, `chat/ChatComposer.tsx` 6                                                                                                                                                                                                                                                        |
| 1 each: `vite.config.ts`, `pnpm-lock.yaml`, `ToolsSettingsPanel.tsx`, `SettingsScopeSentence.tsx`, `RightPanelSurfaceContent.tsx`, `ChatComposer.tsx`, `ThreadNotificationCoordinator.tsx`, `RightPanelTabs.tsx`, `appInit.tsx`, `terminal/Manager.ts`, `storageCleanup.ts`, `agentContextBudget.json`, `peer/handoff/ThreadHandoff.ts`, `peer/PeerMcpClient.ts`, `apps/server/package.json`, `DesktopBackendRecovery.ts` | `provider/EventNdjsonLogger.ts` 5, `terminal/Manager.ts` 4, `storageCleanup.ts` 3, `MessagesTimeline.tsx` 2, and 1 each in 19 more (right panel, command palette, closed-view store, settings inheritance, project settings, media actions, thread menu, session store, MCP project handlers, desktop Vite config, test fake environment) |

## 4. Test gates per stage

Every stage runs the fork's own CI unchanged: `banneret-server-tests`, `banneret-web-tests`,
`banneret-full-tests`, `banneret-hub-regression`, `banneret-relay-conformance`, `banneret-egress` and
`banneret-docs`. A stage merges when they pass. On top of that:

| Stage | Extra gate                                                                                                                                                                                                   | Why                                                                                        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| 0     | `git diff HEAD^1 HEAD` is empty; the merge-base with the v0.1.14 tag is the tag itself; a dry-run merge of v0.1.15 shows about 19 conflicts, not 1,000+; the sync job runs green on a manual trigger         | Proves the record commit changed only history                                              |
| 1, 2  | The `UPSTREAM_TAG` file updated; the route tree regenerated; `check-identity.mjs` passes (upstream adds new T3 names every release); `hook-budget.mjs` reported in the PR; `check-no-source-patching` passes | The fork's existing sync steps (`maintaining.md`)                                          |
| 1, 2  | The Hub server starts. The fork refuses to start with an MCP tool missing from `banneret/dispatchCatalog.ts`. Upstream adds two after v0.1.14, `t3_thread_force_stop` and `t3_thread_group`, both in stage 2 | A missing classification is a startup failure, not a test failure                          |
| 1, 2  | Mobile check (`scripts/banneret/mobile/check.sh`): the pinned stock client pairs, opens a company thread and answers a request                                                                               | Upstream pairing changes (#49448, #51174) touch the same server paths                      |
| 1, 2  | Layout browser tests over the viewport matrix for the sidebar, right panel and composer                                                                                                                      | The three files with the most conflicts are layout code                                    |
| 2     | Hand-off guard tests (`peer/handoff/ThreadHandoff.test.ts` and `src/banneret/`), the move-thread tests, and a check that no group id or name reaches a relay fact or a peer outside the thread's workspace   | Upstream hand-off code roughly doubled, and groups add a new field that crosses peer links |
| 3     | Each adaptation PR carries its own tests and map update, as usual                                                                                                                                            | Normal delivery rules                                                                      |

Typecheck runs come from CI. Locally, run them only through the host's shared heavy-job lock.

## 5. Verdicts on each overlap

Legend:

- **Keep ours:** the fork's code stays as it is.
- **Replace:** take upstream and delete ours.
- **Adapt:** keep the fork's behaviour but build it on upstream's mechanism.
- **Effort:** S is under half a day, M is half a day to 2 days, L is 2 to 5 days, XL is more than 5.

"In fork" means the upstream PR is already in the fork's files through v0.1.14, so the question is
duplication, not conflicts. "Stage 1" or "Stage 2" means it arrives with that merge.

### 5.1 Device trust and pairing

| Upstream                                              | Arrives | Verdict                                                                                        | Effort                  |
| ----------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------- | ----------------------- |
| #49448 approve headless hosts from a signed-in device | Stage 1 | **Keep ours** for company "confirm new devices"; take upstream's code as-is (it stays dormant) | M (three server merges) |
| #49797 connect to every machine on the account        | Stage 1 | Take as-is; dormant in fork builds                                                             | included above          |
| #51174 pair directly over T3 Connect                  | Stage 2 | **Adapt:** use its key-bound pairing code on the server; the Connect trigger stays dormant     | S                       |

The brief expected the company "confirm new devices" switch to reuse #49448's approval flow. **The code
does not support that.**

- #49448 stores every approval in T3's own relay, keyed to a T3 Connect account's verified email. The
  host side needs a linked Connect account (`apps/server/src/cloud/HostEnrollment.ts`,
  `infra/relay/src/environments/HostRequests.ts`, `apps/web/src/components/cloud/HostRequests.tsx`).
- Fork releases build with T3 Connect off and no egress to T3 (decision MACH-03), so the flow never runs.
- It also solves the opposite problem. A host joins a person's account. The fork's switch is a host
  owner trusting a new device (`banneret/firstDevice.ts`, `ownerConfirmations.ts`,
  `personDeviceStore.ts`, dormant through `workspacePolicy.ts`).

What is reusable:

- the small helpers in `packages/shared/src/hostRequest.ts` (key thumbprint, masked address, code);
- the interaction pattern: compare a code, then a one-time approval before linking;
- #51174's server-side `bindToSessionKey`, which does not depend on Connect and fits the fork's
  key-bound device proofs.

Conflict hotspots:

- `apps/server/src/peer/PeerLinks.ts`, the fork's largest edit to an upstream file: link creation and
  redirect, beside upstream's new peer-fetch setup;
- `apps/server/src/auth/EnvironmentAuth.ts`: the fork's person-session hooks, beside #51174's pairing
  change;
- `apps/server/src/server.ts`.

Open fork drafts #553, #552 and #533 change the same files. Rebase them after Stage 1, or land them first.

**Decided (owner took agent recommendation, 2026-12-10).** No opt-in T3 Connect switch; MACH-03 stays as it is. (The question was whether a release should
ever offer T3 Connect as an opt-in switch, off by default, which alone would make #49448, #49797 and
#51174 do anything in fork builds.)

### 5.2 MCP servers, and how Safeguards keys map onto them

| Upstream                                                                                                                                                     | Arrives | Verdict                                                                                                  | Effort |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- | -------------------------------------------------------------------------------------------------------- | ------ |
| #47943 Labs MCP gateway; #47948 Settings → Tools and import; #45175 per-thread servers and skills; #45362 per-project add; #45306 environment variable names | In fork | **Adapt.** The fork already hooks the right places and duplicates nothing. The work is in the key model. | M      |

The fork hooks upstream at the right places:

- the gateway's outgoing HTTP client (`banneret/gatewayApprovalClient.ts`, `upstreamMcpApproval.ts`);
- every built-in toolkit tool, through `withAdvertisedSchemas` in `mcp/McpHttpServer.ts`;
- the plugin proxy.

Fork edits inside upstream's `mcp/` folder are a few lines in 9 files. Since v0.1.14, upstream has not
changed how servers are named. The only related change is #52128, which marks already-imported servers.

How the approved Safeguards keys (PRD-SAFE-workspace-policy-per-role) map onto upstream's model:

| Safeguards key                                | Upstream identifier it matches                                                                                                                                                                                                  | Example                    | Can the Hub hold the call today?                                                                                                                                                                                                                                          |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| built-in `banneret_*`                         | The tool name on the app's own MCP server, as its handler receives it                                                                                                                                                           | `banneret_thread_move`     | Yes                                                                                                                                                                                                                                                                       |
| built-in upstream tools (`t3_*` and others)   | Same handler, same bare name (`t3_mcp_server_update`, `pull_request_merge`, `delegate_task`, `t3_thread_force_stop`)                                                                                                            | `t3_mcp_server_update`     | **No.** The PRD's key pattern accepts only `banneret_*`.                                                                                                                                                                                                                  |
| `mcp:<server>`                                | `McpServerName`, the key of `settings.mcpServers` (lowercase, at most 48 characters; `t3-code` and `t3-code-direct` are reserved). A project may replace a server of the same name; a thread can only switch servers on or off. | `mcp:tracker`              | **Only when the call goes through the gateway:** Labs gateway on, an HTTP server, and the app holding a sign-in token for it. Command-line servers, servers authorised only by a header key, and every server while Labs is off go from the agent straight to the server. |
| `mcp:<server>/<tool>`                         | Server as above. Tool is the bare `params.name` of the MCP `tools/call`, with no provider prefix.                                                                                                                               | `mcp:tracker/create_issue` | Same limit as the row above                                                                                                                                                                                                                                               |
| `mcp:<server>` for a plugin or company source | The plugin manifest's `source`: `co-<sourceId>` for a company source, the plain id for a personal plugin                                                                                                                        | `mcp:co-<sourceId>`        | Yes, through the plugin proxy                                                                                                                                                                                                                                             |

What has to be normalised:

- **One key function.** Add a single function in contracts that builds the key from surface, server
  and tool. Call it from `holdWrite` (`banneret/plugins/approvals.ts`), the plugin proxy and
  `approveUpstreamCall`. It lowercases the server and checks it against `McpServerName`.
- **Never parse a provider's own prefix into a key.** Claude shows `mcp__<server>__<tool>`, and
  OpenCode joins server and tool with `_`, which is ambiguous.
- **Imported servers** keep the name the import chose (for example with a `-2` suffix), not the
  agent's own name.
- **Reserve the `co-` prefix,** or a personal server named `co-x` shares a key with a company source.
- **Tool names containing `/`** can only be covered by the whole-server key.

Draft #581 (Safeguards server) touches only two upstream files: `orchestration-v2/runtimeLayer.ts` and
`settings/ToolsSettingsPanel.tsx`. Draft #580 (Safeguards UI) touches none. Both already sit on
upstream's server and tool names, so they inherit the gaps above but need no rework for the sync.

**Decided (owner took agent recommendation, 2026-12-10).** All three, before #581 merges:

1. Should the built-in key pattern widen beyond `banneret_*`, so upstream tools such as
   `t3_mcp_server_update`, `pull_request_merge`, `delegate_task` and `t3_thread_force_stop` can be
   listed? Agent recommendation: yes. Today an agent can call `t3_mcp_server_update` to re-add a listed
   server under a new name, and that call cannot be held.
2. Servers that never pass through the Hub cannot be held. Should the Safeguards screen hide them, or
   show them as "can't be enforced"? Agent recommendation: show them as "can't be enforced".
3. Should `mcp:<server>` follow the server's name only, or also its address, so that re-adding a server
   under a new name does not escape the entry? Agent recommendation: name plus address.

### 5.3 Threads: move, import, hand-off, continue; file downloads

| Upstream                                                                               | Arrives | Verdict                                                                                                                                                   | Effort                                                               |
| -------------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| #47234 move threads between projects, recover missing folders                          | In fork | **Adapt.** Same-workspace project moves in `banneret_thread_move` should call upstream's `ThreadWorkspaceService.moveWorkspace` instead of rebuilding it. | M                                                                    |
| #44773 import, #44774 hand-off to a linked machine, #44775 continue on another machine | In fork | **Keep ours.** The fork already wraps upstream's hand-off engine with guards and duplicates nothing.                                                      | M (upstream's hand-off code roughly doubled; re-run the guard tests) |
| #43833, #33827 file downloads                                                          | In fork | **Adapt.** Web downloads already go through the fork's file transfer. Add the server-side check described below.                                          | S + S                                                                |

Move:

- The only real duplicate is a project-to-project move inside one workspace. The fork's `relocate` in
  `banneret/ThreadMove.ts` rebuilds that from upstream's own commands.
- Moves between workspaces, copy, role endings, lease checks and the agent tool have no upstream
  counterpart. Keep them.
- Folder recovery is upstream-only, and the fork already uses it through `scratchPromotionGuard.ts`.

Hand-off:

- `banneret/handoffGuard.ts` wraps upstream's layer.
- The stage 1 conflict in `peer/handoff/ThreadHandoff.ts` is one line. Upstream's fix does the same
  thing, so take upstream's line and drop the fork's.
- The `PeerMcpClient.ts` conflict is two additions, so keep both.
- The fork's relay `chat/Handoffs.ts` (passing a task lease between people) and
  `agents/SandboxHandoff.ts` are different features with the same word in their names.

Downloads:

- The web client routes every download through the fork's transfer check
  (`web/banneret/fileDownload.ts`, `server/banneret/files/transferAccess.ts`).
- Upstream's own download route on the server does not apply that check.
- Gate it in `assets/AssetAccess.ts` and `ws.ts`, as its own small PR, before relying on the company
  transfer lock for clients other than the fork's web client.
- Upstream's deletion of `readBinaryPreview.ts` does not affect any fork code.

### 5.4 Thread groups and workspaces

| Upstream                                                                                          | Arrives | Verdict                                                                                                              | Effort                                                     |
| ------------------------------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| #51000 group related threads across projects and machines (experimental, Labs); #51169 pin groups | Stage 2 | **Adapt:** workspaces sit on top of groups (approved direction). Take upstream's groups unchanged as the data model. | L in total: about 1.5 days of merge, plus the design below |

What an upstream group is:

- **A field, not a table.** It is an optional field on each thread, `group: {id, name}`, set by the
  command `thread.group.set` (compare-and-set) or at thread creation. There is no group table.
- **Automatic joins.** A fork joins its source's group. A thread an agent starts, locally or on a
  linked machine, joins its parent's group. A hand-off carries the group across.
- **Across machines.** There is no sync. Clients join groups by id across every connected machine.
- **Switches.** The per-machine setting `threadGroupsEnabled` (Labs) turns groups on. The MCP tool
  `t3_thread_group` exists only while it is on.
- **Names.** A group's name is usually a thread title.

What a fork workspace is:

- Membership belongs to a checkout, not a thread: folder and repository claims in `workspaces.json`,
  plus a `scratch-owners.json` entry for a thread with no project.
- The Default workspace, `personal`, holds everything else.
- The server works out a thread's workspace from its project (`workspaceThreadListFilter.ts`). The
  sidebar filters threads by workspace before upstream's sidebar logic runs.

How they fit (agent recommendation):

- **Claims stay the only truth for workspaces.** A group never decides a workspace. Otherwise, adding a
  thread to a company group would put its checkout in front of the company, which breaks the privacy
  rule: nothing reaches a company relay unless the person placed that checkout there.
- **A group is organisation inside a workspace.**
- **Company workspaces** get the groups of checkouts the person placed in them, and nothing else.
- **Default `personal`** groups behave exactly like upstream's.
- **The relay never sees groups.** Relay facts are built field by field with no titles
  (`banneret/relay/Facts.ts`). Exposure goes through peer links instead: thread list and detail, a
  launch on a linked machine, and hand-off import all carry the group.
- **Group ids and names must not leave the thread's workspace.** Names are as sensitive as thread
  titles. Ids link threads across workspaces and machines.
- **No migration.** The fork stores no group data today.

| Option                                                             | How                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Effort         |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| **A. Each group sits inside one workspace** (agent recommendation) | A group belongs to the workspace of the thread it started on. The fork wraps `thread.group.set`, thread creation, agent spawn and hand-off import, and refuses a join from another workspace. An automatic join from another workspace starts the thread ungrouped instead of failing. `group` is removed from MCP and peer-link output for callers outside that workspace. A company workspace's groups are then exactly the groups over checkouts the person placed there. | M–L (2–3 days) |
| **B. Groups may span workspaces; workspaces are only a view**      | The sidebar already shows each workspace its part of a group. The server removes `group` from everything that goes to a caller in another workspace, a linked machine or a shared host. Cheaper, but one group id links personal and company threads, and the UI shows partial groups.                                                                                                                                                                                       | M (1–2 days)   |

Also:

- Add a fork feature switch so a company can lock groups off in its workspace.
- Classify `t3_thread_group` in `dispatchCatalog.ts`.

Upstream files touched: `orchestration-v2/Orchestrator.ts`, `mcp/spawnGroup.ts`,
`mcp/toolkits/thread/handlers.ts`, `mcp/toolkits/project/handlers.ts`, `mcp/OrchestratorMcpService.ts`,
`peer/handoff/ThreadHandoff.ts`, `Sidebar.tsx`, `ThreadGroupDialog.tsx` and `lib/draftThreadGroup.ts`.

**Decided (owner took agent recommendation, 2026-12-10).** Option A: each thread group stays inside one workspace.

### 5.5 Subagents panel

| Upstream                                                                    | Arrives | Verdict                                                                                                                                | Effort |
| --------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| #49751 Subagents panel and lineage; #52489 delegate counting fix (one line) | Stage 2 | **Adapt.** Keep "Working now" on Today; "Agents and chats" takes its agent rows from upstream's subagent tree and keeps its chat rows. | M      |

- "Working now" covers every connected machine, linked peer and relay session, which upstream does not.
- "Agents and chats" (`orchestratorSurface/workModel.ts`) lists only direct children on one machine.
  Upstream's tree (`descendantSubagentsAtom`) is nested and has a consistent status word, but leaves out
  chats.
- Five "keep both" conflicts: `rightPanelStore.ts`, `closedViewStore.ts`, `RightPanelTabs.tsx`,
  `RightPanelSurfaceContent.tsx` and `CommandPalette.tsx`.

**Decided (owner took agent recommendation, 2026-12-10).** Suppress it on orchestrator threads. The question: the Subagents tab opens by itself whenever a thread delegates, so it will
pop up on the main orchestrator thread all the time. Should it be suppressed on orchestrator threads, or
replace "Agents and chats" there? Agent recommendation: suppress it on orchestrator threads.

**Built, 2026-12-10.** Both parts. The five "keep both" files kept every line of the fork's layer through the
sync. See [orchestrators](../map/orchestrators.md).

### 5.6 Input needed, Workflows and Needs you

| Upstream                                     | Arrives | Verdict                                                                                 | Effort                                          |
| -------------------------------------------- | ------- | --------------------------------------------------------------------------------------- | ----------------------------------------------- |
| #51045 a background wait can need the person | Stage 2 | **Adapt.** Read it in three fork places that today read only the old "pending request". | M                                               |
| #48616 Workflows as one decision space       | In fork | **Adapt.** Show upstream's workflow questions in Needs you, linking to their row.       | M; L for drawing company cards inside Workflows |

#51045:

- The Work tab picks it up by itself.
- "Working now", relay host facts (`banneret/relay/Facts.ts`) and Needs scoping (`NeedsWorkspace.ts`)
  read only the pending request, so they will disagree with the Work tab until they also read the new
  flag.

Can company approval cards render in upstream's decision space?

- **Not as they stand.** Workflows answers every row through one call that signals the workflow run.
  Filing a company card there would send the decision to the workflow engine and skip the relay's
  checks.
- The workable route is a new row type in `WorkflowInbox` that draws the fork's existing card and
  decides through the card's own call, with workspace filtering added, because Workflows is per
  machine. That is L effort in a 2,000-line component.
- A smaller, cleaner step: show a held call raised by a workflow step on that run's row. Today it lands
  in Needs you with no link to its run.

**Decided (owner took agent recommendation, 2026-12-10).** Needs you is the single decision space. The question: there are now two "Needs you" lists, Needs you itself and the Workflows
"Needs you" scope. Which one is the person's single decision space, with the other only linking to it?
Agent recommendation: Needs you, with Workflows questions listed there. Related: the fork's memory
"Workflow review" now shares a name with upstream Workflows.

### 5.7 Notifications per tab, and workspace-tab signals

| Upstream                                               | Arrives | Verdict                                                                               | Effort                                          |
| ------------------------------------------------------ | ------- | ------------------------------------------------------------------------------------- | ----------------------------------------------- |
| #51172 notifications respect each tab's project filter | Stage 2 | **Adapt.** Build the planned workspace-tab signals on the coordinator #51172 extends. | M, plus M to watch Needs on inactive workspaces |

- #51172 silences notifications for threads outside a browser tab's sidebar filter, in
  `ThreadNotificationCoordinator.tsx`.
- The coordinator already sorts each thread change into finished, needs input or working. Route each
  event to a counter for the thread's workspace, using the rule `banneret/workspaceNotifications.ts`
  already uses. A change outside the active workspace then lights its tab, which is what the mockup on
  `design/workspace-tabs` shows: a needs count, an unread dot or a working ring.
- **Blocker:** the relay feed is followed only for the active workspace, so a live needs count on an
  inactive tab needs a small per-relay watcher.

**Still open (no agent recommendation was given):** should the sidebar's project filter also mute other workspaces' tab
signals? And once tabs carry those signals, should the "a thread in another workspace finished" toasts
stop?

### 5.8 Machine load warnings and Health

| Upstream                                                        | Arrives | Verdict                                               | Effort |
| --------------------------------------------------------------- | ------- | ----------------------------------------------------- | ------ |
| #44713 machine load warnings; #45273 smaller, hideable warnings | In fork | **Adapt.** One reading of the machine, one judgement. | M      |

- The Health tiles on Today come from company health sources, not this machine, so they do not
  overlap.
- The real duplicate is `banneret/resources/OwnCgroup.ts`. It reads the same kernel files as upstream's
  `resourceTelemetry/HostResources.ts` (memory, disk free, pressure), with different thresholds. A
  person can see a warning in the sidebar but not in the Machines dialog, or the other way round.
- Take host memory, disk and pressure from `HostResources`. Keep the fork-only readings: cgroup quota,
  process count, inodes, out-of-memory kills, and pool limits.

**Agent decision, pending review:** upstream's fixed levels by default; a company's shared machine follows its pool's
warning thresholds. See [PRD-POOL-quota-and-pressure-display](../prd/PRD-POOL-quota-and-pressure-display.md).

### 5.9 Environments

| Upstream                                      | Arrives | Verdict                                                                                                                      | Effort |
| --------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------- | ------ |
| #49799 rename a machine everywhere            | Stage 1 | **Adapt.** Take it.                                                                                                          | S      |
| #49354 pin favourite machines                 | Stage 1 | **Adapt.** Take it, and add pins to the fork's own machine picker (`newThreadPickerGrouping.tsx`), which sorts without them. | S      |
| #49772 stop waiting on often-offline machines | Stage 1 | **Take as-is.** It works with T3 Connect off. The fork picker can also treat those machines as expected to be silent.        | S      |

**Agent decision, pending review:** renaming a machine does not rename it in the company relay's directory. The relay
label is copied once at join and follows stricter rules (`banneret/relay/Enrolment.ts`); it changes through a new join.
The Machines dialog shows the relay label beside the local name where they differ. The pins and the often-offline
handling in the fork picker are built ([map/ui-layout.md](../map/ui-layout.md)).

### 5.10 Outside MCP clients can force-stop stuck runs

| Upstream                                              | Arrives | Verdict                                                                                           | Effort |
| ----------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------- | ------ |
| #50935 `t3_thread_force_stop` for outside MCP clients | Stage 2 | **Take it;** classify it in `dispatchCatalog.ts` in the same merge, or the server will not start. | S      |

- The tool is hidden from threads, so the Hub's orchestrators and delegates cannot use it. It serves
  outside MCP clients (another tool driving the Hub).
- The useful fork follow-up: Pause (`banneret/Pause.ts`) stops runs only by interrupting them, so a run
  that ignores Stop keeps going. Pause could fall back to the same internal force stop.

**Decided (owner took agent recommendation, 2026-12-10).** Force-kill after a grace period. The question: should a safety pause force-kill a run that ignores Stop, or only report it
as still running? Agent recommendation: force-kill after a grace period.

### 5.11 Conflict risks

| Upstream                                                         | Arrives       | Verdict                                                                                                                                                                                                               | Effort |
| ---------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| #43948 ask before reading usage and sign-in                      | In fork       | **Keep ours.** The usage switch reads only what upstream's gated drivers publish. It never goes around the consent gate. Small fix: its "usage can't be read" state should offer upstream's usage-access prompt.      | S      |
| #42576 customisable sidebar rows; #45136 hide unused nav entries | In fork       | **Keep ours.** The orchestrator marker sits in the title, so it moves with it. The company rows ignore the hide list.                                                                                                 | S      |
| #51169 pinned groups                                             | Stage 2       | **Keep ours;** merges cleanly. Unpinning a group affects only the active workspace's members, because the sidebar's thread list is already filtered.                                                                  | S      |
| `Sidebar.tsx` in general                                         | Stage 1 and 2 | Two real conflicts. (1) Rewrap upstream's new thread list with the fork's workspace filter. (2) Move the fork's draft filter into upstream's new `useSidebarDrafts`, or other workspaces' drafts leak into the count. | S–M    |
| #49694 thread pop-out windows (Labs, desktop)                    | Stage 2       | **Adapt.** A pop-out draws the thread directly and skips the fork's workspace route guard. After a workspace switch in the main window, it keeps showing a thread from the old workspace.                             | M      |

- **Agent decision, pending review:** "hide unused navigation entries" does not cover the company rows
  (Today, Board, Map, Feed, Team).
- **Decided (owner took agent recommendation, 2026-12-10).** When the main window switches workspace, a popped-out thread from the old workspace stays open,
  labelled with its workspace.

## 6. Mechanical pass: hotspots by overlap

Method:

- Took each of the 114 upstream `feat`, `refactor` and `perf` commits after v0.1.14 and intersected its
  files with the 266 upstream files the fork edits. 71 of the 114 touch at least one fork-edited file.
- The table ranks those files on two signals: real conflict hunks in the trial merges, and how many
  upstream feature commits went through a file that merged cleanly. A clean merge can still break
  behaviour.

| File                                                         | Conflict hunks (stage 1 + 2) | Upstream feat/refactor/perf commits | All upstream commits | Fork lines | Upstream lines | Notes                                                                                    |
| ------------------------------------------------------------ | ---------------------------- | ----------------------------------- | -------------------- | ---------- | -------------- | ---------------------------------------------------------------------------------------- |
| `apps/web/src/components/Sidebar.tsx`                        | 2 + 7                        | 10                                  | 18                   | 23         | 1,351          | Groups, pins, pop-outs, scope refactor, drafts                                           |
| `apps/web/src/components/chat/ChatComposer.tsx`              | 1 + 6                        | 7                                   | 16                   | 40         | 671            | Pop-outs and composer features                                                           |
| `apps/server/src/ws.ts`                                      | 0                            | **18**                              | 27                   | 12         | 1,104          | Clean merge, but most behaviour churn; every new RPC crosses the fork's dispatch catalog |
| `apps/web/src/components/settings/SettingsScopeSentence.tsx` | 1 + 9                        | 2                                   | 4                    | 5          | 398            | Largest single conflict                                                                  |
| `apps/server/src/provider/EventNdjsonLogger.ts`              | 0 + 5                        | 0                                   | 1                    | 15         | 206            | Upstream rewrote the flush (#51606)                                                      |
| `apps/server/src/peer/PeerLinks.ts`                          | 0                            | (pairing PRs)                       | –                    | 161        | 152            | Fork's largest upstream edit; device trust lives here                                    |
| `packages/contracts/src/orchestrationV2.ts`                  | 0                            | 8                                   | 21                   | 6          | 458            | Groups and input-needed fields                                                           |
| `apps/server/src/orchestration-v2/ProjectionStore.ts`        | 0                            | 8                                   | 16                   | 1          | 2,019          | Groups and input-needed projections                                                      |
| `apps/web/src/components/chat/MessagesTimeline.tsx`          | 2 + 2                        | 7                                   | 14                   | 4          | 333            |                                                                                          |
| `apps/server/src/terminal/Manager.ts`                        | 1 + 4                        | 4                                   | 8                    | 9          | 521            |                                                                                          |
| `apps/web/src/components/CommandPalette.tsx`                 | 0 + 1                        | 5                                   | 7                    | 48         | 160            | Subagents and pinned machines                                                            |
| `apps/server/src/peer/handoff/ThreadHandoff.ts`              | 1 + 1                        | –                                   | –                    | small      | about 543      | Hand-off guards; groups carried on import                                                |

**Top five to watch:** `Sidebar.tsx`, `ChatComposer.tsx`, `ws.ts`, `PeerLinks.ts` with
`EnvironmentAuth.ts`, and `SettingsScopeSentence.tsx`.

## 7. Keeping the sync current afterwards

**Decided (owner took agent recommendation, 2026-12-10).** Weekly stable syncs, merge commits only:

- **Follow stable tags weekly.** Upstream releases a stable tag every few days (v0.1.14 on 2026-12-05,
  v0.1.15 on 2026-12-07). The daily job is right to try each one. A sync that waits a month means
  thousands of commits.
- **Fix the daily job in Stage 0:**
  - merge from a full clone, not a partial one;
  - tolerate submodules that upstream removed;
  - open a `sync/<tag>` PR on any failure, not only on conflicts, so a failure is visible instead of a
    silent red run.
- **Sync PRs land as merge commits.** Agent recommendation: block squash on `sync/*` branches, through
  the sync job's own merge or a repository rule. This single rule prevents a repeat of section 1.
- **Nightly tags only on request,** when a fork feature waits on an upstream change.
- **Keep the fork layer thin.** Watch the `hook-budget.mjs` delta in each release's notes; today it is
  1,461 lines.

## 8. In-flight fork work

| Work                                            | State   | Recommendation                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Safeguards server (draft #581)                  | On hold | The three key questions in 5.2 are decided. Rebase after Stage 1; it touches only two upstream files, so it can land before Stage 2. Add the shared key function, widen the key pattern to upstream tools, key servers by name plus address, and show servers the Hub cannot hold as "can't be enforced". |
| Safeguards UI (draft #580)                      | On hold | No upstream files touched. Rebase with #581 and land them together.                                                                                                                                                                                                                                       |
| Workspace-tab signals (draft #579, mockup only) | Mockup  | Keep it a mockup until Stage 2 lands. The signals should be built on #51172's coordinator (5.7), and the mockup should show how a tab looks when the project filter mutes it.                                                                                                                             |
| Peer and device drafts #553, #552, #533         | Draft   | They touch `PeerLinks.ts` and device confirmation, which Stage 1 also changes. Land them before Stage 1, or rebase them right after it.                                                                                                                                                                   |

## 9. Follow-up: pop a whole workspace out into its own window

**Status:** built, off by default. What the window does: [map](../map/workspaces-and-enrolment.md). It
is drawn by the main page like a #49694 pop-out, with a router of its own, which needs neither a desktop
change nor a second connection. The note below is what was known before building it.

To do after the sync, building on #49694. **Feasibility note:**

- **How #49694 works.** One page draws into extra desktop windows. There is a single router, every
  store is shared, and a pop-out shows one thread view and closes when the main page reloads.
- **What a workspace window needs.** Its own sidebar, routes and company pages, bound to one workspace.
  That means a router per window and a workspace override for everything inside it.
- **What stands in the way.**
  - The active workspace is one global value, read in about 47 web files.
  - The relay feed is followed only for the active workspace (the same blocker as in 5.7).
  - The desktop app assumes one main window.
- **The alternative.** A real second app window opened on a workspace address. That doubles the
  connections and collides on shared local-storage keys.
- **Effort:** L to XL. It becomes practical once the workspace value is passed down rather than read
  globally, which the 5.7 signals and the 5.11 pop-out fix both move towards.

## 10. Decisions

The owner took the agent recommendations below on 2026-12-10. Each is marked **decided (owner took agent
recommendation, 2026-12-10)** unless noted.

1. **Thread groups:** decided. Option A, each group stays inside one workspace (5.4).
2. **Safeguards keys:** decided. Widen the built-in key pattern to upstream tools; show servers the Hub
   cannot hold as "can't be enforced"; key servers by name plus address (5.2).
3. **Stage 2 target and cadence:** decided, **changed by the owner**. No wait for stable v0.1.16:
   Stages 1 and 2 run back to back to current upstream `main`. After that, weekly stable syncs and merge
   commits only, as recommended (3, 7).
4. **The single decision space:** decided. Needs you, with Workflows questions listed there (5.6).
5. **T3 Connect:** decided. It stays off; company device confirmation keeps the fork's own mechanism
   (5.1).
6. Smaller choices:
   - Pause force-kills a run that ignores Stop, after a grace period (5.10): decided.
   - The Subagents tab is suppressed on orchestrator threads (5.5): decided.
   - A popped-out thread stays open, labelled with its workspace, when the main window switches
     workspace (5.11): decided.
   - Still open, because the plan gave no agent recommendation for them: load warning thresholds (5.8);
     the project filter muting tab signals, and whether other-workspace toasts stop (5.7).

## 11. Follow-up: Focus mode (plan after the build-out)

Tracked in [issue #590](https://github.com/CoreosG/banneret-hub/issues/590). Focus mode is one view across
the workspaces a person opts in. Two shapes are open: switch between the per-workspace orchestrators, or
one Focus orchestrator that talks only to the opted-in workspaces' orchestrators. Either way it adds no new
cross-workspace path; it uses the existing orchestrator links. It builds on thread groups inside one
workspace (5.4), Needs you as the single decision space (5.6), the per-workspace tab signals (5.7) and the
workspace window work (9). Plan it after the build-out.
