# Workspaces and joining a relay

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

A workspace's project claims merge by claim key. Each claim records its own update time and removal marker.
Editing workspace metadata or assigning a different folder preserves the times of untouched claims.
The newest live claim wins a key, with workspace id breaking ties.
[packages/contracts/src/banneretWorkspaces.ts]

Nothing is reported to a company relay unless the person put that checkout in the company workspace. A
project matches by two keys, its folder and its repository, and claim times never decide between them:

- A folder claim beats a repository claim.
- A repository claim applies only to a folder no workspace has ever claimed, removed claims and deleted
  workspaces included. A folder that was claimed and then given up is in Default.
- The web app shows a project by those two rules. The server is stricter, and gives a project no owner when
  two workspaces claim it, by folder and repository or by the same key, or when a company claims its
  repository but not its folder. Nothing about such a project is reported to any company, and its automatic
  work is held as if the relay's pause state were unknown. A project orchestrator role stored for it stays on
  the machine and is not published to the relay.
- **Agent decision, pending approval.** The server's other workspace checks refuse such a project too, even
  while the web app shows it in one workspace. Hand-off, thread move, moving a No project thread into it, file
  transfer and starting a thread there from an agent are refused, agent thread lists leave its threads out, and
  worktree housekeeping skips any check that includes it.
- A project whose folder has no Git remote is not such a project: no repository claim can match it, so its
  folder claim alone decides, and an agent can start a thread there. An agent launch that is refused says why:
  no such project, an unreadable remote, an unclear owner, or a company relay that did not confirm membership.
  [apps/server/src/banneret/mcpProjectLaunch.ts]

[packages/contracts/src/banneretWorkspaces.ts] [apps/server/src/banneret/relay/Facts.ts]

### Setting one project's workspace from a terminal or an agent

`banneret project workspace <project> <workspace>` takes a project id or a path inside its folder, and a
workspace name, id or `Default`. It asks the running server, which uses the same rules as `t3_project_update`
with `workspace`, and prints where the project was and where it is.

- **Agent decision, pending approval.** A move writes the claim on that project's folder only, never on its
  repository, so no other checkout changes workspace. Moving to Default records the folder as given up.
- When another workspace claims the repository, the folder can go to that workspace or, if it is the only one
  claiming it, to Default. Any other target is refused. Manage workspaces moves a whole repository.
- Moving into a company workspace is refused without `--share-with-company` (`shareWithCompany: true`), and
  when the company's relay does not confirm that the person is a member.
- Where a joined company asks for device confirmation, both the command and the tool refuse every move: the
  person makes it in the app on a confirmed device.

[apps/server/src/banneret/projectWorkspace.ts] [apps/server/src/banneret/projectWorkspaceCli.ts]

## What it is

A **workspace** is a named scope over the projects a person already has. The sidebar, threads, drafts and the
command palette follow the active workspace [docs/banneret/enterprise.md:10-13].

There are two kinds [packages/contracts/src/banneretWorkspaces.ts:16]:

- **Solo**: plain T3 Code. It never contacts a relay. **Default** is the default Solo workspace. It is implicit:
  it holds every project that no other workspace claims and has no workspace record. The local CLI selects it
  with `--workspace personal`. [apps/web/src/banneret/workspaces.logic.ts] [apps/server/src/banneret/localThreadCli.ts]
- **Enterprise**: the workspace of one company **relay** this machine has joined. It adds the team screens the
  relay advertises [docs/banneret/enterprise.md:15-16, 95-99].

**Joining** (protocol name: enrolment) binds one **machine** (one Banneret Hub server, identified by T3's
`environmentId`) to one relay and one person. The result is a machine key, a **device token** and one Enterprise
workspace per relay [relay-v1/README.md:82-83; apps/server/src/banneret/relay/Enrolment.ts:3-7, 255-256]. A
machine can join several relays; each keeps its own key, token and state [docs/banneret/enterprise.md:72-76].

## Parts

| Part                            | Where                                                                                                                         | What it does                                                                                   |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Workspace record and merge rule | contracts `packages/contracts/src/banneretWorkspaces.ts`                                                                      | The `BanneretWorkspace` shape, `banneretWorkspaces.list` / `.put` calls, the newest-wins merge |
| Workspace file                  | app server `apps/server/src/banneret/Workspaces.ts`                                                                           | Each machine's copy, `<stateDir>/banneret/workspaces.json`                                     |
| Workspace state and switcher    | web `workspacesStore.ts`, `workspaces.logic.ts`, `WorkspaceSwitcher.tsx`, `WorkspaceDialog.tsx`, `WorkspaceProjectPicker.tsx` | Merges every machine's copy, filters the sidebar, stores the active workspace                  |
| Join client                     | app server `apps/server/src/banneret/relay/Enrolment.ts`, `RelaySigning.ts`, `RelayClient.ts`                                 | One state machine per relay; holds the key and token; makes every relay call                   |
| Join screens                    | web `EnterpriseWizard.tsx`, `enrolmentStore.ts`, `enterprise.logic.ts`, `OutsideWorkspace.tsx`                                | The wizard, status lines, Machines list, Leave                                                 |
| Join server                     | relay `internal/hub/enrolment/enrol.go`, `browser.go`, `machines.go`; `internal/hub/store/relay.go`                           | `/enroll/start`, `/enroll/poll`, the confirm page, approval, machines, revocation              |
| Sign-in and admission           | relay `internal/hub/auth/*`                                                                                                   | Browser sign-in, the admitted-people list (the `staff` table), admission checks                |
| Operator commands               | relay `internal/hub/staffcmd/run.go`, `pairings.go`                                                                           | `hub staff add\|list`, `hub pairings list\|approve\|refuse`                                    |

The relay as a server is in [relay.md](relay.md). Its stored tables and `hub.json` are in
[relay-data-and-config.md](relay-data-and-config.md). Roles and permissions are in
[roles-and-permissions.md](roles-and-permissions.md). Shared machines and seats are in
[pool-and-shared-machines.md](pool-and-shared-machines.md). The workspace tabs and switcher layout are in
[ui-layout.md](ui-layout.md).

## Behaviour

### Feature choices

The local service stores [workspace feature switches](ui-layout.md#workspace-feature-switches)
in `banneret/features.json` in its state directory. A choice names a workspace, feature and boolean
value. Company choices use the member ID from that machine's enrolment. Default choices have no
workspace or member ID and require no relay. Named Solo choices use the workspace ID with no member ID.

Switches default to on where supported. [Agent setup sync](skills-and-instructions.md#agent-setup-sync) has independent machine and project opt-ins. Turning a switch off keeps the underlying data and
the feature's own preferences. The service publishes saved choices to clients through
`server.banneretFeaturesWatch`. Changing a choice through `server.banneretFeaturesSet` needs Settings write
access. The setting is local to the service on the selected machine.

For a company workspace, the service reads feature locks from the enrolled relay's capabilities
and resolves the lock before the saved choice and default. An on lock still requires the feature's
scope, prerequisites, relay support and permissions. A write to a locked switch is refused and the
saved choice stays in `features.json`. Default and other workspaces use their own choices and policy.

The enrolment state file holds the last valid policy for its relay, machine and member. An unreadable
or expired refresh, a failed connection, or an omitted lock section leaves that policy in force,
including across restart. Once the relay advertises support, it must send a valid lock section to
change the policy. An empty section explicitly clears locks. Workspace features stay suspended when
support is known and the current member has no valid policy. Pages for a workspace that has never
advertised lock support open immediately with no company locks. Leaving or losing the enrolment
discards its policy.
A machine set to [fail closed](relay.md#capabilities) instead turns a pinned company workspace's features
off while its relay's answers fail verification.
A damaged saved join counts as a policy that cannot be read, not as no company rules: that workspace's
features are off and its tool and Memory rules are unreadable until it is joined again or removed. It still
counts as a company this machine has joined
[apps/server/src/banneret/Features.ts].
Policy changes use the same feature-change stream as member edits. Background work and cached tool
calls check the effective value, and connected agents receive MCP `tools/list_changed`. Turning a
feature off suspends new work and leaves the safety controls and limits on running work in force.

The service uses defaults if the file is invalid JSON or contains an invalid choice. It moves the
damaged file alongside the original under a unique `features.json.unreadable-*` name. If that move
fails, the service retries it before saving a replacement. Settings shows the recovery message
until a new choice is saved. Pause recovery and other Hub operations remain available.

### Thread groups

Thread groups are upstream's Labs feature: `group: {id, name}` on each thread, with no group table. A group
stays inside one workspace (approved: option A of the upstream sync plan, section 5.4). A group never decides a
thread's workspace; claims do. With no workspace set up, groups behave as upstream's
[apps/server/src/banneret/threadGroupWorkspaces.ts].

**Agent decision, pending approval,** how the rule is applied:

- Joining a group that another workspace's thread on the machine carries is refused. A thread created with such a
  group, or handed over with it, starts without one.
- A thread that moves to another workspace leaves its group. A copy into another workspace starts without one.
- The app offers only the active workspace's groups, including those with threads on other machines
  [apps/web/src/banneret/threadGroupScope.ts].
- Across a link, only the Default workspace's threads are grouped by agents: neither machine can compare the two
  workspaces. Grouping a company thread over a link leaves it ungrouped.
- An agent or linked machine outside a thread's workspace does not see the thread's group. Relay facts carry no
  group.
- Known gap: assigning a whole project to another workspace does not change its threads' groups. A group that
  covered other projects then shows in each workspace with only that workspace's threads.

### Workspace record

| Field         | Meaning                                                                          | Source                                                     |
| ------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `id`          | Opaque. Enterprise: `ent-` + first 16 hex of SHA-256 of the relay origin         | contracts `banneretWorkspaces.ts:20`; Enrolment.ts:255-256 |
| `name`        | Display name. Enterprise starts with the relay's display name and keeps a rename | Enrolment.ts:640-646                                       |
| `kind`        | `solo` or `enterprise`                                                           | contracts `banneretWorkspaces.ts:16`                       |
| `projectKeys` | `repo:<repository key>` or `path:<environment>:<folder>`                         | contracts `:23-24`; workspaces.logic.ts:23-27              |
| `updatedAt`   | ISO time of the last change; the newest copy wins                                | contracts `:25-26`                                         |
| `relay`       | `{origin, displayName}`, Enterprise only                                         | contracts `:27-28`                                         |
| `deleted`     | Tombstone; keeps an older copy from bringing the workspace back                  | contracts `:29-30`                                         |

Rules:

- Every machine keeps its own copy in `workspaces.json` under its state directory. Writes are serialised and
  atomic (write a staging file, then rename) [Workspaces.ts:20-25, 27-28, 47-58].
- A missing or unreadable file reads as empty [Workspaces.ts:36-45].
- `put` merges by `id`: the newest `updatedAt` wins; equal times break by comparing the JSON text, so every
  client converges [contracts `banneretWorkspaces.ts:52-72`].
- The web client merges its own writes with every connected machine's copy. When a machine loads, the client
  sends it the records it lacks or holds older [workspacesStore.ts:147-162, 164-176; workspaces.logic.ts:181-190].
- A machine that does not answer within 10 seconds counts as empty and never blocks the switcher
  [workspacesStore.ts:33-47].
- The picker lists each project on each connected machine on its own row, by the project's title. Where two
  rows have the same title or repository, both also name the machine and folder
  [apps/web/src/banneret/WorkspaceProjectPicker.tsx].
- **Agent decision, pending approval.** Ticking a row claims that checkout's folder and removes it from every
  other workspace. It claims the repository too only when no other listed checkout of it stays outside; a
  claim on the repository elsewhere is released, and a Solo workspace keeps the folders it showed by it.
  Unticking releases the folder, which goes to Default, and the repository claim too once the workspace holds
  no other checkout of that repository. A row left as it was changes no claim.
- **Agent decision, pending approval.** Saving never shares a project as a side effect. A checkout a company
  shows by its repository claim alone reads "Not shared with the company"; only its **Share** button, followed
  by Save, claims its folder. A save or a delete that would give a company any other project the person did not
  tick, by releasing the claim that kept its owner unclear, lists those projects and asks first.
- **Move to workspace** in a project's sidebar menu (the folder header, and the project dropdown's right-click)
  writes that folder's claim alone, as the command above does, and asks before a company gets it
  [apps/web/src/banneret/moveToWorkspace.ts].
- **Agent decision, pending approval.** A project whose owner is unclear also shows in Default, marked
  "Ownership unclear", so it can be moved from there [apps/web/src/banneret/workspaces.logic.ts].
- **Agent decision, pending approval.** At start, a machine adds that claim where both the project and the
  company's repository claim date from before v0.1.1409 was published, unless the folder was ever claimed or
  released or another workspace claims the repository too [apps/server/src/banneret/companyFolderBackfill.ts].
- A project created while a named workspace is active joins it by its folder: added, cloned (from the palette
  or a link), imported during setup or added to another machine. It does so even when another workspace claims
  its repository, and a folder that is already claimed stays where it is. An existing project never moves this
  way [apps/web/src/banneret/claimNewProject.ts].
- **Agent decision, pending approval.** When a project is created in Default and its repository is known to be
  a company's, its folder is released in that company workspace, so the company does not get it
  [apps/web/src/banneret/claimNewProject.ts].
- A checkout nobody has claimed or released by folder shows with its repository claim, however it arrived. A
  company gets it only once its folder is claimed: ticked, added, taken or shared in the company workspace.
- Starting a task in an existing folder is refused when another workspace claims the folder or its repository,
  also when its claim names the folder through a link. A new checkout of the company's own repository is
  accepted, and its folder is claimed [apps/server/src/banneret/TakeDelivery.ts].
- **Agent decision, pending review.** Starting a task in a new folder under a chosen folder is refused, before
  the folder is made, when another workspace claims the new path, anything inside it, the chosen folder or its
  repository, or the nearest claimed folder above. A claim that names any of these through a link counts.
- Deleting a workspace leaves a tombstone; its projects go to Default, never to another workspace that also
  claims them [apps/web/src/banneret/workspaces.logic.ts].
- An Enterprise tombstone is one machine leaving the company. While another machine holds the workspace live and
  is enrolled, or its enrolments are not read yet, the client keeps showing it with its projects. While any
  machine holds it live, the client sends no machine the tombstone or the project claims it released, and it
  never sends the live workspace back to the machine that left, neither when a machine loads nor when a
  workspace is saved: only that machine's own join recreates it [apps/web/src/banneret/workspaces.logic.ts,
  apps/web/src/banneret/workspacesStore.ts].
- A live company copy on a machine not enrolled in that company is stale while another machine holds the
  company live and is enrolled: the client leaves it out of every merge and never passes it on. A machine
  whose enrolments are not read yet keeps its copy, and so does a company no machine is in
  [apps/web/src/banneret/workspaces.logic.ts].
- **Agent decision, pending approval.** Each No project thread has one workspace on the machine that runs it.
  The machine keeps one scratch project. Its Banneret state file `scratch-owners.json` keys ownership by thread ID
  within that machine. New No project threads take the workspace of their draft. The first read records any
  unambiguous main orchestrator designation for an existing thread. A thread with no entry, or whose
  workspace has been deleted, belongs to Default; a thread whose owner was lost belongs to no workspace. Ownership leaves the thread and its folder in place.
  An unreadable file blocks No project create and move until a person repairs it, from the switcher's
  warning. `t3 thread scratch-owners repair` only says to use the app, and shows nothing: a shell is not a person, and the preview names workspaces and thread titles. The repair previews
  what it recovers, backs the old file up beside it (mode 0600) and, after a confirm, keeps the entries
  that name Default or a known workspace and the owners that main designations name. A thread nothing
  durable names an owner for is not put in Default: it is recorded as unassigned, hidden from agents,
  peers, Default lists and callers that reach every workspace until a person chooses its owner,
  per thread, in the same dialog. The person's own devices still list it. Nothing repairs
  the file or assigns a thread automatically.
  [apps/server/src/banneret/ScratchOwnership.ts] [packages/contracts/src/banneretWorkspaces.ts]
- The active workspace is this device's choice, kept in browser storage under `banneret:active-workspace`. An
  id that no longer names a live workspace falls back to Default [workspacesStore.ts:61-69, 106-114;
  workspaces.logic.ts:71-77].
- A route to another workspace names that workspace and asks before showing the thread. Cancelling returns to
  the last view in the active workspace, else Home, and never reopens Settings or Usage
  [apps/web/src/banneret/WorkspacesHost.tsx] [apps/web/src/banneret/useWorkspaceThreadRoute.ts].
- A thread popped out into its own window (T3's Labs setting, desktop only) is bound to the workspace it was
  opened from. Switching the main window's workspace leaves it open. While the person has workspaces, the
  window's name starts with its workspace's name. Everything the pop-out draws reads that workspace: its relay
  feed, feature switches and pause state, never the main window's. It shows the thread only while the route
  rules above would with that workspace active, and closes when they would not: the person leaves or deletes
  the workspace, the thread moves to another one, or its No project owner is lost. Until the app can tell, it
  draws nothing. [apps/web/src/banneret/PopoutWorkspace.tsx] [apps/web/src/banneret/popoutWorkspace.logic.ts]
  [apps/web/src/banneret/workspaceScope.ts]
- _Agent decision, pending review:_ a refused pop-out closes, as upstream closes one whose thread is gone,
  instead of showing a message. The label is the native window's name; no label is drawn inside the window,
  which has no mockup.
- The sidebar's thread, project and draft filters, New thread, thread groups, and file transfers are handed
  the workspace of the part of the app they act for, so a bound part never reads the main window's choice. A file download
  started from a pop-out follows the pop-out's workspace
  [apps/web/src/banneret/workspaceScope.ts] [apps/web/src/banneret/routerWorkspace.ts].
- Known gap: dialogs and new threads that an action in a pop-out opens in the main window still use the main
  window's workspace.
- **Workspace window** (desktop only, off until this device's browser storage holds
  `banneret:workspace-windows` = `on`): the workspace switcher's **Open workspace in new window** shows the
  current workspace in a second window, named after it. The window has its own router and is bound to that
  workspace, whatever the main window switches to: its sidebar, threads, drafts and company pages (Today,
  Needs you, Board, Map, Feed, Team, Roles, Pool, Chats and channels). Asking again raises the same window.
  It closes when the person leaves or deletes the workspace, and when the main window reloads.
  [apps/web/src/banneret/workspaceWindowStore.ts] [apps/web/src/banneret/WorkspaceWindows.tsx]
  [apps/web/src/banneret/WorkspaceWindowShell.tsx]
  - A thread shows as a pop-out shows it. Its right panel and terminal, Settings, Usage and every other page
    open in the main window, as do dialogs, toasts, the command palette and Add project. A thread of another
    workspace sends the window home.
    [apps/web/src/banneret/WorkspaceWindowThread.tsx] [apps/web/src/banneret/workspaceWindow.logic.ts]
  - **New thread** in the window starts in the project being viewed, or else the workspace's default project,
    without the project picker. The window's project filter is its own and is not saved.
    [apps/web/src/banneret/workspaceWindowSidebar.ts]
  - _Agent decision, pending review:_ the main window's page draws the window, as it draws a pop-out, because
    the desktop app answers only its main window. So it needs no second connection and no desktop change.
  - _Agent decision, pending review:_ the switch is a browser storage key with no settings row, and the window
    has no workspace switcher, tabs or command palette. None of these has a mockup.
- Removing a project closes the tabs of its chats. If the open chat was one of them, the app goes Home; in
  Settings, closing it goes Home [apps/web/src/banneret/leaveRemovedProject.ts].
- Switching workspace, or editing one so the open chat leaves it, moves off that chat to the workspace's
  last view or Home. In Settings and Usage the page stays open and closing it goes Home
  [apps/web/src/banneret/useSwitchWorkspace.ts].
- A client with environment maintenance authority can name a workspace when launching a new No project thread.
  An Enterprise destination also requires a configured join on that machine. The server stores ownership before
  publishing the creation. An existing thread keeps
  its ownership. A local agent's new scratch thread inherits the workspace of its creator or source thread.
  Unreadable ownership files are quarantined. Threads fall back to Default until ownership can be recorded
  again [apps/server/src/banneret/scratchCreation.ts] [apps/server/src/banneret/ScratchOwnership.ts].
- Any project can be put in an Enterprise workspace. The join wizard pre-ticks the projects whose git remote
  matches the relay's repository list and that no workspace holds; the person may change the selection
  [EnterpriseWizard.tsx:414-442;
  WorkspaceDialog.tsx:171-186]. The relay is never told which projects a workspace holds. It hears only the
  hashed `projectKey` of a thread's repository in activity facts [relay-v1/README.md:185-188, 287-290].
  Copies choose their destination before creating the thread. An explicit Default destination prevents any
  previous company ownership on the source from being inherited.

### Joining: the relay's pairing record

A pairing is stored in the relay database (`relay_pairings`). Its state is persistent.

| State               | Entered when                                                                                       | Deadline                                  | Leaves to                                             |
| ------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------- |
| `pending`           | `POST /enroll/start` succeeds                                                                      | code life, 10 min [store/relay.go:29]     | `awaiting_approval`, `approved`, `refused`, `expired` |
| `awaiting_approval` | a person not yet admitted types the right code [store/relay.go:356-357]                            | approval wait, 7 days [store/relay.go:30] | `approved`, `refused`, `expired`                      |
| `approved`          | an admitted person types the right code, or an approver approves [store/relay.go:351-355, 367-418] | none                                      | (final)                                               |
| `refused`           | see reasons below                                                                                  | none                                      | (final)                                               |
| `expired`           | a deadline passes, or the 5th wrong code [store/relay.go:165-180, 330-333]                         | none                                      | (final)                                               |

- Deadlines are applied on every read of the pairing; nothing runs on a timer [store/relay.go:163-180, 212-218].
- Refused reasons: `declined`, `not_staff`, `network_identity_mismatch`, `environment_enrolled`, and for an outside
  collaborator `outside_grant_lost`, `outside_entry_removed`, `outside_2fa_off`, `outside_identity_mismatch`.
  Expired reasons: `code_expired`, `too_many_attempts`, `approval_expired` [relay-v1/openapi.yaml:7904-7922].
  The wizard says why for each [apps/web/src/banneret/enterprise.logic.ts:64-118].
- Ended pairings are deleted 8 days after their last deadline, by the daily sweep [store/relay.go:33, 725-729;
  cmd/hub/main.go:240-242].

### Joining: steps

1. The Hub makes an Ed25519 key from 32 random bytes. It calls `POST /enroll/start` with the public key and the
   machine facts: `environmentId`, label, kind, hostname, OS, Hub version, `policyFingerprint: null`, sandbox
   off [Enrolment.ts:1348-1361, 295-309]. The call is signed with that key and counter `0`, and carries no token
   [relay-v1/README.md:102-103; enrolment/enrol.go:86-98].
2. The relay replies with a pairing id, an 8-character confirm code (`[A-Z2-7]{8}`), a browser URL on its own
   origin and the deadline [enrolment/enrol.go:131-150; relay-v1/openapi.yaml:6085-6100].
3. The Hub refuses the answer if the browser URL is on another origin, or carries the code
   [Enrolment.ts:1363-1368]. Only then does it write the key and the `requested` state [Enrolment.ts:1372-1392].
4. The person opens the browser URL, signs in through the relay's identity source and types the code. The page
   shows the machine's label, hostname, OS and environment, the warning "Only confirm a code that your own
   Banneret Hub is showing you right now", and a required "I recognise this machine" tick
   [enrolment/browser.go:32-65, 147-150].
5. The relay checks the code [store/relay.go:311-363]:
   - a wrong code counts toward 5 attempts. With the network identity check on, only the machine's own network
     identity uses up attempts;
   - a shared-machine pairing confirmed by anyone without the role named Founder (a role-name check) is refused `not_staff` (see Known gaps);
   - with the network identity check on, the start's network identity must equal the person's, or
     `network_identity_mismatch`;
   - an environment held by a live machine of another person is refused `environment_enrolled`;
   - an admitted person is approved at once; anyone else goes to `awaiting_approval`.
6. **Approval of a new person.** An approver decides on the relay's people page (`/admin/hub/staff`, "Waiting for
   approval") or with `hub pairings approve|refuse` on the host [web/templates/staff.html:31-38;
   staffcmd/pairings.go:18]. The page needs a sign-in younger than 5 minutes and the `relay.admin` permission
   [auth/member.go:16-29; auth/boundary.go:69-70; store/durable.go:311]. Approving re-checks admission, adds
   the person (a `staff` row) with the default role, and creates the machine in one transaction
   [enrolment/browser.go:232-240; store/relay.go:391-416]. Declining ends the pairing `declined`
   [enrolment/browser.go:224-230].
7. The Hub polls `POST /enroll/poll` no sooner than `retryAfterMs` (relay value 2 s; Hub floor 1 s)
   [cmd/hub/main.go:548; Enrolment.ts:322-328]. On `approved` every poll returns `machineId` and a fresh token
   until a signed call with a token succeeds; each fresh token replaces the last [store/relay.go:462-488;
   enrolment/enrol.go:193-205]. The relay stores only the SHA-256 digest of a token [enrolment/enrol.go:54-61;
   signed.go:75-78].
8. The Hub stores the token and the capabilities key and member ID the same poll offers, then reads
   `GET /relay/v1/capabilities`. It writes the Enterprise workspace and moves to `configured` once the answer
   is accepted. With a key, it must verify and match the member and device; the pin is saved only then,
   together with that answer's revision and policy. A poll without a key enrols unpinned (HTTPS only).
   Joining again replaces a join whose answers stopped verifying, keeping its locks and pool rule until
   the replacement is set up. A relay that [rotates its key](relay.md#capabilities) needs no new join.
   [Relay contract](../../banneret/relay-v1/README.md#authenticating-the-enrolled-response)

   **Agent decision, pending approval.** A join that holds safeguards also reads the relay's pause state
   before it is set up, and the accepted answer must not name another machine. A relay that offers neither
   chat nor `pauseResource` keeps no pause state: the accepted answer, naming this machine, then sets the
   join up.

9. While `configured`, the Hub sends `POST /facts` every 30 s and refetches capabilities when
   `capabilitiesVersion` changes [Enrolment.ts:1175-1210, 322-325].

### Joining: the Hub's state per relay

One state file per relay, `<stateDir>/banneret/relays/<hash>.json`, plus secrets `banneret-relay-key-<hash>`,
`banneret-relay-token-<hash>` and, during a join again, `banneret-relay-key-next-<hash>` [Enrolment.ts:3-11,
101-110]. `<hash>` is the first 16 hex of SHA-256 of the relay origin. The state is persistent; health is in
memory only [Enrolment.ts:8-9].

| State               | Means                                                             | Driver action        |
| ------------------- | ----------------------------------------------------------------- | -------------------- |
| `none`              | never joined, or ended; may carry the last `reason` and `message` | idle                 |
| `requested`         | start answered; waiting for the code                              | poll                 |
| `awaiting_approval` | code confirmed; waiting for an approver                           | poll                 |
| `approved`          | token received; setup not finished                                | finish setup         |
| `configured`        | joined; holds `me`, label, sharing, last OK time                  | heartbeat every 30 s |
| `revoked`           | the relay answered `token_revoked`                                | idle                 |

[Enrolment.ts:130-173, 1212-1230]

Transitions [Enrolment.ts:18-31, 940-1000, 1315-1475]:

| From                                                                      | Event                                             | To                                                     |
| ------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------ |
| `requested`, `awaiting_approval`                                          | poll `approved` with a token                      | `approved` (secret written, then state)                |
| `requested`, `awaiting_approval`                                          | poll `approved` without a token                   | `none`, reason `token_lost`                            |
| `requested`, `awaiting_approval`                                          | poll `refused` / `expired`                        | `none`, the relay's reason                             |
| `requested`, `awaiting_approval`                                          | key secret missing                                | `none`, `key_lost`                                     |
| `requested`, `awaiting_approval`                                          | person cancels                                    | `none`, `cancelled`                                    |
| `approved`                                                                | capabilities call succeeds                        | `configured`                                           |
| `approved`                                                                | 401 `unauthenticated`, then poll returns a token  | `approved`, new token                                  |
| `approved`                                                                | a setup call gets an answer it cannot use         | `approved`, health `invalid_reply`; retried on backoff |
| `approved`                                                                | person forgets the machine                        | `none`, `forgotten` (still listed on the relay)        |
| `approved`, `configured` (unpinned)                                       | 401 `token_revoked`                               | `revoked`                                              |
| `configured` pinned, or `approved` replacing a pinned join                | 401 `token_revoked` (unsigned)                    | unchanged, health `refused`; secrets and hold kept     |
| `configured` with health `refused`                                        | heartbeat                                         | body-free capabilities check only; no data sent        |
| `approved` replacing a pinned join                                        | approval or reissue without a key                 | unchanged, health `invalid_capabilities`; hold kept    |
| `configured`                                                              | Key or token missing at startup                   | `none`, `key_lost` or `token_lost`, with recovery hold |
| `configured`                                                              | Leave, relay confirms                             | `none`, `left`; workspace tombstoned                   |
| `configured`                                                              | Leave, relay replies 404 or 401 `unauthenticated` | `none`, `unknown_machine`                              |
| `configured` (relay unreachable)                                          | Forget                                            | `none`, `forgotten`; the relay still lists the machine |
| `none`, `revoked`, `configured` with health `refused` / `unknown_machine` | Join again                                        | `requested` with a new key                             |
| `approved` with health `refused` / `invalid_capabilities`                 | Join again                                        | `requested` with a new key, hold kept                  |

- Writes go secrets first, then the state file; removals go state file first. Start-up deletes secrets no state
  matches, and sets aside an unreadable state file [Enrolment.ts:9-11, 599-611].
- Health values (memory only): `healthy`, `unreachable`, `outside_check_pending`, `clock_wrong`, `refused`,
  `unknown_machine`, `forbidden`, `invalid_reply` [packages/contracts/src/banneretRelay.ts:90-100].
- A 403 sets `forbidden` only when it is about the connection: `network_identity_mismatch` on any call, the
  capabilities read, the heartbeat or the secret-pattern read it needs, a setup call, or this machine's own
  removal. Any other 403 goes to whoever asked and leaves health alone
  [apps/server/src/banneret/relay/Enrolment.ts].
- Replacing the state file is retried for 2 s on Windows, which refuses it while anything has the file open.
  The Hub's other saves that rename a new file over the old one retry the same way, as do the server's
  secrets and environment ID [apps/server/src/banneret/retryLockedRename.ts].
- Backoff doubles from 2 s to at most 60 s; a relay's `Retry-After` is clamped [Enrolment.ts:743, 322-328].
- Leave keeps or tombstones the Enterprise workspace, as the person chooses [Enrolment.ts:1422-1475].
- The web reads the join state from its own server only: every 2 s while the wizard is open, every 30 s
  otherwise. Reading state never calls a relay [enrolmentStore.ts:1-3, 350-351].
- Wizard screens: `address`, `code`, `awaiting`, `finishing`, `connected`, `revoked`
  [enterprise.logic.ts:26-27].

### One token per environment

- A device token belongs to one `environmentId` and one person, not to a workspace [relay-v1/README.md:82-83].
- At most one live machine per environment: a unique index on live `environment_id` [store/durable.go:223].
- Re-joining by the same person replaces the old machine: the old one is revoked with `revoked_by = 'replaced'`
  and its counters are deleted [store/relay.go:254-289]. Re-joining by another person is refused
  `environment_enrolled` until the old machine is removed [store/relay.go:349-350].
- Shared-machine pairings use a separate key space (`pool/<id>`, pairing ids `pr_host_…`), so a Hub cannot replace a
  host credential [store/relay.go:243-252].

### Machines list and revocation

- `GET /machines` shows the caller's own machines. Holders of `hub.machinesAll` also see colleagues' live
  machines that share their name (`agents_and_name`), or every live machine if they also hold `relay.admin`.
  Revoked machines of others show only to `relay.admin`. Machines of people the caller may not see are left out.
  Shared machines show only to their owner and `relay.admin` [enrolment/machines.go:73-88].
- `DELETE /machines/{id}`: the machine's owner or a `relay.admin` holder. Unknown or hidden machines get 404; a visible
  one the caller may not revoke gets 403 [enrolment/machines.go:148-179].
- Revoking closes the machine's event streams, rebuilds snapshot heads and drops its activity facts
  [enrolment/events.go:357-371].
- "Connected" means heard within 90 s [enrolment/machines.go:92; relay-v1/README.md:371]. While the relay is
  unreachable a row reads **Unknown: relay unreachable** with when the machine was last seen, and the list is read
  again when the relay answers. Opened during an outage, the list says it loads then
  ([machine status](machines-and-environments.md#machine-status)).
- With a [signed machine policy](safety.md), a row reads **Policy outdated** or **Policy refused**, with a line
  saying what that means there; nothing shows when all is well. This machine's row follows what its own Hub
  verified; other rows follow the fingerprint the relay reports. A machine that refused the policy shows a banner
  in place of company pages, with **See machine** opening this list
  [apps/web/src/banneret/MachinePolicyControls.tsx, machinePolicy.logic.ts].

### Removing a person

- A `relay.admin` holder removes a person on the people page (fresh sign-in, 5 min) [auth/staff.go:25-34, 84-87].
  The relay refuses to remove or demote the last holder of `relay.admin` (`last_founder`)
  [store/durable.go:365-377; auth/staff.go:94-95].
- Removal, in one transaction: their machines are revoked (`revoked_by = 'removed'`), their waiting pairings are
  refused `not_staff`, Team presence is deleted, and the staff row goes [store/durable.go:385-400;
  store/relay.go:586-600].
- The relay's 30-second watch pass then emits `staff.removed`, closes the person's streams and drops their
  snapshot heads [enrolment/watch.go:25-27, 130-167; events.go:341-347].
- Leaving the identity source (not an org member any more) is caught by the admission watch, which re-reads
  membership every 10 minutes. It ends the person's sessions, revokes their machines with the watch's reason,
  refuses their waiting pairings and deletes Team presence. The `staff` row stays [auth/watch.go:146-166, 297-306;
  store/relay.go:586-624].
- Every later signed call from a removed person's machine gets 401 `token_revoked` [enrolment/signed.go:125-130,
  158-159].

## Interactions

- **Contract calls:** `POST /relay/v1/enroll/start`, `POST /relay/v1/enroll/poll`, `GET /relay/v1/machines`,
  `DELETE /relay/v1/machines/{machineId}`, `GET /relay/v1/capabilities` [relay-v1/openapi.yaml:2066, 2096,
  2132, 2371, 2400]. Shapes: `EnrolStartRequest`, `EnrolStartResponse`, `EnrolPollRequest`, `EnrolPollResponse`,
  `MachineFacts`, `Machine`, `MachinesPage` [relay-v1/openapi.yaml:6044-6200].
- **Relay browser pages:** `GET /admin/hub/enroll?pairing=…`, `POST /admin/hub/enroll/confirm`,
  `POST /admin/hub/enroll/approve`, `POST /admin/hub/enroll/decline` [enrolment/server.go:25-29, 229-234].
- **Hub server calls (RPC):** `banneretWorkspaces.list`, `banneretWorkspaces.put`; `banneretRelay.probe`,
  `.status`, `.start`, `.cancel`, `.leave`, `.machines`, `.revokeMachine`, `.matchProjects`
  [contracts `banneretWorkspaces.ts:10-13`; `banneretRelay.ts:51-69`].
- **Events:** `staff.removed`, `capabilities.changed` (see [relay.md](relay.md)).
- **What leaves the machine** after joining: machine facts, activity facts for Enterprise projects only, usage
  percentages, sharing choice [docs/banneret/enterprise.md:310-320; Facts.ts:3]. Solo projects send nothing.
  The activity reader uses the heartbeat’s relay to resolve project ownership without an interactive session.
  Session IDs and the last successful activity read belong to that relay. A failed thread or provider read
  reuses only previous activity for projects still owned by that workspace. If project ownership cannot be
  read, the machine sends no activity facts.

## Mechanism and shipped defaults

| Setting or rule                      | Kind            | Shipped value                                             | Where it is set              | Source                                            |
| ------------------------------------ | --------------- | --------------------------------------------------------- | ---------------------------- | ------------------------------------------------- |
| Confirm code life                    | safety          | 10 min                                                    | constant                     | store/relay.go:29                                 |
| Wrong codes before expiry            | safety          | 5                                                         | constant                     | store/relay.go:31                                 |
| New person needs approval            | safety          | on                                                        | constant (no setting)        | store/relay.go:356-357                            |
| Approval wait                        | shipped default | 7 days                                                    | constant (see Known gaps)    | store/relay.go:30                                 |
| Who approves                         | mechanism       | `relay.admin`, fresh sign-in 5 min                        | constant                     | auth/member.go:16-29                              |
| Default role for an approved person  | shipped default | `staff`                                                   | `hub.json` `roles.default`   | config/config.go:67-83                            |
| Recognition tick on the confirm page | safety          | required                                                  | constant                     | enrolment/browser.go:56-59, 147-150               |
| Network identity check               | mechanism       | on (`tailscale`) unless `none`                            | `hub.json` `networkIdentity` | config/config.go:183-184; cmd/hub/main.go:569-571 |
| Starts per source                    | safety          | 10 a minute                                               | `DefaultLimits`              | enrolment/server.go:96                            |
| Polls per pairing                    | safety          | 120 a minute                                              | `DefaultLimits`              | enrolment/server.go:96                            |
| Pending pairings                     | safety          | 3 per source, 1000 in all                                 | `DefaultLimits`              | enrolment/server.go:96                            |
| Join sign-ins                        | safety          | 5 per person and per network login every 10 min; 256 open | constant                     | auth/enrol.go:50-51, 67                           |
| Ended pairings kept                  | mechanism       | 8 days                                                    | constant                     | store/relay.go:33                                 |
| Hub heartbeat                        | mechanism       | 30 s                                                      | `DEFAULT_OPTIONS`            | Enrolment.ts:322-325                              |
| Hub request timeout, reply cap       | safety          | 10 s, 1 MiB                                               | constant                     | RelayClient.ts:7-8                                |
| Workspace RPC timeout                | mechanism       | 10 s                                                      | constant                     | workspacesStore.ts:34                             |

## Known gaps

- The approval wait is fixed at 7 days in code, and nothing lets a company change who approves or switch approval
  off.
  [PRD-RELAY-admission-settings](../prd/PRD-RELAY-admission-settings.md)
- The network identity check is on unless set to `none`, and the browser pages and approval need a Tailscale
  login even then. [PRD-RELAY-admission-settings](../prd/PRD-RELAY-admission-settings.md)
- Shared-machine pairing [enrolment/browser.go:160; store/relay.go:345] and the relay page's text use the role
  name "founder"; approval itself checks `relay.admin` [enrolment/server.go:232-233]. The Hub's join screens say
  "an approver" or "a company admin", and show the approval deadline only when the relay sends one.
  [provider seams PRD](../prd/PRD-PLUG-neutral-1-provider-seams.md).
- Staff are keyed by GitHub id and sign in with GitHub OAuth; the identity source is not a seam yet.
  [provider seams PRD](../prd/PRD-PLUG-neutral-1-provider-seams.md)

## Decisions

- [RELAY-01 Each company runs its own relay; the relay never dials a machine](../decisions/RELAY-01-self-hosted-outbound-only-relay.md)
- [RELAY-03 Approving new people is a safety limit](../decisions/RELAY-03-new-person-approval-is-safety.md)
