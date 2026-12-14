# Machines and environments

**Status:** Approved · 2026-12-01

> Reflects fork `3435387e59` and relay `10097e3ab`. Map = shipped and approved.

## What it is

A **machine** is one Banneret Hub server that has joined a relay. The whole server joins, whichever workspace is
active [docs/banneret/enterprise.md:66-67]. Removing or revoking a machine takes away that one server's device
token; it does not touch other machines or the physical host.

An **environment** is T3 Code's word for one server a client is connected to. Banneret Hub keeps T3's environment
model unchanged: an environment keeps its id across restarts and address changes [docs/internals/05_remote.md:7-12].
The word "environment" is used only where T3's own UI says it (Settings → Environments, Linked environments).

A server that has not joined any relay is still an environment but not a machine. It never contacts a relay
[docs/banneret/enterprise.md:67; docs/banneret/privacy.md:11-18].

## Parts

| Part                            | Where it lives                                                                                               | What it does                                                                                                                                                                                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server environment              | app server, `apps/server/src/environment/ServerEnvironment.ts`                                               | Owns the environment id (`userdata/environment-id`) [apps/server/src/config.ts:177]                                                                                                                                                                       |
| Relay join state, per relay     | app server, `apps/server/src/banneret/relay/Enrolment.ts`                                                    | Joins this server to one relay, sends machine facts, reads the machine list. One state file per relay at `userdata/banneret/relays/<hash>.json` [Enrolment.ts:2-6]. State machine: see [workspaces-and-enrolment.md](workspaces-and-enrolment.md) (RELAY) |
| Machines dialog                 | web, `apps/web/src/banneret/MachinesDialog.tsx`                                                              | "Your machines" (join, leave) and "Company machines" (list, remove)                                                                                                                                                                                       |
| Machine picker for Take/Release | web, `apps/web/src/banneret/leaseMachineStore.ts`, `MachineSelection.tsx`                                    | Chooses which connected machine runs a task's take or release. Rules: see [tasks-and-leases.md](tasks-and-leases.md) (TASK)                                                                                                                               |
| Machine resources               | web, `apps/web/src/banneret/ui/MachineResources.tsx`; contract `packages/contracts/src/banneretResources.ts` | Live readings of the viewer's own machine (disk, inodes, memory, CPU, pids, pressure)                                                                                                                                                                     |
| Relay machine records           | relay, `internal/hub/enrolment/machines.go`                                                                  | Stores machines, lists them, revokes them                                                                                                                                                                                                                 |
| Peer links (T3)                 | app server, `apps/server/src/peer/**`                                                                        | Lets agents on one environment work on another (upstream T3)                                                                                                                                                                                              |
| Worktree storage cleanup (T3)   | app server, `apps/server/src/storageCleanup.ts`                                                              | Removes worktrees by rule                                                                                                                                                                                                                                 |
| Worktree janitor                | app server, `apps/server/src/banneret/worktrees/`; web `WorktreeNeeds.tsx`, `WorktreeDiskLine.tsx`           | Keeps cleanup away from unsaved work, turns the shipped rules on, asks about kept worktrees, measures their disk                                                                                                                                          |

## Behaviour

### Machine facts

A joined machine reports these facts on every heartbeat [relay-v1/README.md:166-168; Enrolment.ts:294-308]:

| Fact                | Value                                                                        | Limit                                                                                      |
| ------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `environmentId`     | T3 environment id                                                            |                                                                                            |
| `label`             | name the person gives at join                                                | pattern `^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$` [packages/contracts/src/banneretRelay.ts:119] |
| `kind`              | `laptop`, `desktop`, `server`, `cloud` [banneretRelay.ts:115]                | chosen in the join wizard [apps/web/src/banneret/EnterpriseWizard.tsx:69-74]               |
| `hostname`          | OS hostname, sanitised                                                       | up to 253 chars, else `hub` [Enrolment.ts:277-284]                                         |
| `os`                | `<type> <release>`, sanitised                                                | up to 64 chars, else `unknown` [Enrolment.ts:300-306]                                      |
| `hubVersion`        | Banneret Hub version                                                         | up to 64 chars [Enrolment.ts:285-291]                                                      |
| `policyFingerprint` | always `null` today                                                          | [Enrolment.ts:307]                                                                         |
| `sandbox`           | always `{enabled: false, image: null}` from a personal server                | [Enrolment.ts:308]                                                                         |
| `poolHostId`        | only when `BANNERET_POOL_HOST_ID` is set and matches `^[A-Za-z0-9_-]{1,64}$` | any other non-empty value stops the server at startup [Enrolment.ts]                       |

The relay sets the machine's owner (from the token) and the last-heard time (from receipt). A machine cannot report either
[relay-v1/README.md:167-168]. The heartbeat runs every 30 seconds while the machine is joined
[Enrolment.ts:324]. What else the heartbeat carries (activity and usage facts) is RELAY's
[relay.md](relay.md).

### Machine names, pins and often-offline machines

T3's own name, pin and uptime, unchanged: a person can rename a machine (Settings → Environments, or the CLI) and
every device shows the new name; can pin it on one device, which lists it first, also in the New thread picker
([ui-layout.md](ui-layout.md)); and a server that is often offline says so, so clients do not wait for it
[docs/internals/09_connection-runtime.md].

A rename does not change the relay's `label`. That is the one sent at join, and heartbeats repeat it
[apps/server/src/banneret/relay/Enrolment.ts]. It changes when the machine joins again; the join form starts
from the current name. **Your machines** in the Machines dialog shows **Joined as <label>** beside the name when
the two differ [apps/web/src/banneret/MachinesDialog.tsx].
_Agent decision, pending review:_ a rename stays local, so what a company sees never changes without the person
sending it.

### Machine status

The relay derives a machine's status; the app shows it [apps/web/src/banneret/enterprise.logic.ts, `machineStatus`].
While the Hub reading the list cannot reach the relay, what it read before is not shown as current: every machine that
was not removed reads Unknown. The list is read again when the relay answers, and rows stay Unknown until that read
succeeds [apps/web/src/banneret/MachinesDialog.tsx]. Until then no other machine is called offline either: a row
behind on the company's policy keeps its badge without the "when it's back online" note
[apps/web/src/banneret/machinePolicy.logic.ts, `machinePolicyRow`].

When the relay refuses, does not allow or no longer knows the machine, or the machine's clock is off, the rows
keep the values they had and a line above the list says why it can't be listed or updated. The same goes for a
relay whose answers don't match this version or whose settings can't be verified. "Does not allow" and those last
two can come from one call while the relay still lists the machines, so then the line shows only when the list
failed [apps/web/src/banneret/enterprise.logic.ts, `machineListBlock`]. The open panel reads the list again
whenever the state changes or clears.

| Status (UI text)                        | Condition                                                                                                                               | Stored where             |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Connected                               | not revoked, and last heard less than 90 s ago [relay internal/hub/enrolment/machines.go:92; relay internal/hub/store/relay_team.go:18] | derived on each read     |
| Not heard from                          | not revoked, never heard or heard 90 s ago or more                                                                                      | derived on each read     |
| Unknown: relay unreachable, last seen … | not revoked, and the Hub reading the list reports relay health `unreachable`, or has not read the list again since                      | in the open dialog only  |
| Removed                                 | `revokedAt` set                                                                                                                         | relay store (persistent) |

Removed is final. The machine gets 401 `token_revoked` on its next call and its own join state moves to `revoked`
[Enrolment.ts:31]. To use the relay again, the server joins again.

### Who sees and removes which machine

| Rule                                    | Value                                                                                                                                                                                               | Source                                           |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Own machines                            | always visible                                                                                                                                                                                      | [relay internal/hub/enrolment/machines.go:77-79] |
| Other people's live machines            | visible with permission `hub.machinesAll`, and only if the machine's owner shares `agents_and_name`, unless the viewer has `relay.admin`; and only when the owner is within the viewer's role scope | [machines.go:80-87]                              |
| Removed machines                        | visible to the machine's owner, and to holders of `relay.admin` when the owner is within their role scope                                                                                           | [machines.go:77-86]                              |
| Shared-machine seats (`poolHostId` set) | visible to the seat's owner and to `relay.admin`                                                                                                                                                    | [machines.go:74-76]                              |
| Remove                                  | the machine's owner or a holder of `relay.admin`                                                                                                                                                    | [machines.go:91, 168-171]                        |
| This machine                            | never offered for removal from itself; it leaves instead                                                                                                                                            | [MachinesDialog.tsx:273]                         |
| Outside collaborators                   | see only their own machines unless they hold `hub.machinesAll`                                                                                                                                      | [MachinesDialog.tsx:234-240]                     |

Ordering: live machines first, newest heartbeat first, never-heard last, then newest join; removed machines after,
most recently removed first; id breaks ties [machines.go:23-54]. Pages use an opaque cursor `c_<base64>` of up
to 512 chars [machines.go:56-71].

Errors on `DELETE /machines/{machineId}` [machines.go:148-179]:

| Case                                        | Answer                                                                              |
| ------------------------------------------- | ----------------------------------------------------------------------------------- |
| Malformed, unknown or hidden id             | 404 `not_found`, "There is no such machine."                                        |
| Visible but not owner and not `relay.admin` | 403 `forbidden`, "Only the machine's owner or a relay administrator can revoke it." |
| Done                                        | 204, `Cache-Control: no-store`                                                      |

### Machines dialog (from the app)

Open it from the workspace switcher in an Enterprise workspace: **Machines…** [docs/banneret/enterprise.md:86-91].

- **Your machines** lists every connected environment with its join state for this relay. Each row offers
  **Join**, **View join…** (pending, with its confirm code) or **Leave** [MachinesDialog.tsx:80-139].
- A row says "Update Banneret Hub on <label>." when that server is too old for the relay calls or lacks the
  status call. The disk line is hidden while this notice is shown [MachinesDialog.tsx:82-115].
- A joined row states the sharing choice: name and agents visible, agents only, or hidden
  [MachinesDialog.tsx:104-113]. The office sharing default applies when the person set none.
- **Company machines** lists the relay's machine records with owner, kind, hostname and status, plus live
  resources for the viewer's own machines [MachinesDialog.tsx:162-302].
- **Remove** asks once more ("Remove for good") before it revokes [MachinesDialog.tsx:273-285].
- The disk line in **Your machines** shows what that machine's worktrees use and the free space on the disk
  that holds the current worktree folder. While the read runs, the line shows a spinner, elapsed time,
  and any available disk figures. At 10 seconds, the elapsed time gives way to
  **Still measuring — large worktrees take a while**. The client checks for the result every two seconds
  after the machine reports measurement is in progress
  [apps/web/src/banneret/WorktreeDiskLine.tsx] [apps/web/src/banneret/MachinesDialog.tsx:115].
- **Settings → Worktrees → Disk use** shows the same line for every connected machine, also in a Default
  workspace, which has no Machines dialog. A connected machine whose disk read fails shows
  **Couldn't read disk use**. The settings search finds this section as "Worktrees on each machine"
  [apps/web/src/banneret/WorktreeDiskSettings.tsx] [apps/web/src/banneret/settingsSearch.ts].

**Leave** has two modes [MachinesDialog.tsx:305-389]:

| Mode     | Button                   | What happens                                                                                                                                                                                 |
| -------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `revoke` | Leave                    | Tells the relay, then stops contacting it. Projects return to Default unless another machine keeps the workspace.                                                                            |
| `forget` | Forget this machine here | Only offered when the relay cannot be reached or setup cannot finish. Drops local state; someone with `relay.admin` must remove the record on the relay [docs/banneret/enterprise.md:93-95]. |

A machine can join several relays. Each relay gets its own Enterprise workspace, key, token and state file
[docs/banneret/enterprise.md:69-73; Enrolment.ts:2-6].

### Machine resources

The app reads resources from the viewer's own machine through its own server, every 15 seconds while the row is
visible. The relay never measures a person's machine.

One reading and one judgement serve the sidebar warning and the Machines dialog
[apps/server/src/banneret/resources/MachineReading.ts]:

- Host memory, disk, pressure and the levels on them are upstream's
  [apps/server/src/resourceTelemetry/HostResources.ts]. Only a severe level warns, in both places, and the dialog's
  chip uses the sidebar's wording. A company's shared machine judges them by its pool warnings (POOL); every other
  machine keeps upstream's fixed levels.
- The fork adds only what upstream does not read: the person's own cgroup memory cap and CPU quota, process count,
  inodes, out-of-memory kills and pool memory [apps/server/src/banneret/resources/OwnCgroup.ts]. Pressure inside the
  person's own slice warns only against a pool's thresholds.
- macOS and Windows have no cgroup limits; the dialog shows the host's memory, disk and CPU cores instead. On Windows,
  a field with no reading says "Not available on Windows". Memory, CPU and I/O pressure are among them, so only disk
  space can warn there.
- Only Linux sizes folders, so **Show largest folders** is disabled on macOS and Windows and says it is not available
  there.

Shared-machine pressure and quotas are POOL's [pool-and-shared-machines.md](pool-and-shared-machines.md).

### Remote access

Banneret Hub keeps T3's routes: LAN, Tailscale, SSH and peer links [docs/internals/05_remote.md:1-5]. T3 Connect
is switched off in releases (see Mechanism table).

| Route                       | How                                                                                   | Source                                                    |
| --------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Local only                  | New services bind to localhost only                                                   | [docs/user/background-service.md:25]                      |
| LAN and Tailscale addresses | `banneret up --lan` writes `BANNERET_LAN=true` to `service.env`                       | [background-service.md:25; scripts/banneret/brand.mjs:31] |
| Tailscale HTTPS             | `banneret serve --tailscale-serve` or `banneret pair --tailscale`                     | [docs/user/remote-access.md:32-37]                        |
| Desktop-managed SSH         | desktop downloads the runtime to the remote home and forwards the port                | [remote-access.md:43-49]                                  |
| Pairing                     | one-time pairing URL or QR from `banneret pair`; the link scheme is `banneret://pair` | [docs/banneret/maintaining.md:58, 84-91, 98]              |
| Phones                      | the stock T3 phone app pairs directly over LAN or Tailscale                           | [docs/banneret/mobile.md:1-3]                             |

The Hub reads its own machine's Tailscale login, if `tailscale status --json` answers within 3 s, and offers it at
join as an optional second factor [apps/server/src/banneret/relay/tailscaleLogin.ts:16-31; Enrolment.ts:1947].
Whether a relay requires it is RELAY's [workspaces-and-enrolment.md](workspaces-and-enrolment.md).

### Linked environments

Linked environments (T3 Labs, beta) let agents on one machine launch, message and manage threads on another
[remote-access.md:72-85]. Both machines must turn on **Settings → Labs → Linked environments**. A link needs a
fresh pairing code from the target, is one-way, does not chain and expires after 30 days unused. Agents never get
more than the link's access level [docs/user/remote-access.md:76-80; docs/internals/05_remote.md:28-30].

An agent's `delegate_task` to a linked machine starts a thread in a project there, in the project's checkout, or
in a new worktree where that machine starts the project's new threads in one. With `isolation: "worktree"` the
thread always gets its own worktree, made by the same launch as `t3_thread_launch` and branched from the commit
the project has checked out there, not the delegating thread's commit. A link with less than full access skips the
setup script, so the worktree may lack installed dependencies. A project that cannot have a worktree, or a machine
whose version cannot make one this way, refuses the task
[apps/server/src/peer/RemoteDelegation.ts; docs/user/remote-access.md:103].

A shared-machine seat is reached this way: an SSH port forward, then a link to the forwarded address with a code
from `banneret pair` on the seat [docs/banneret/enterprise.md:48-52].

**Waking a linked machine.** A link can have a wake command, a shell command that starts the machine (a
Wake-on-LAN tool, a cloud provider's start command). It is set only from a terminal on the machine that holds the
link, with `t3 environment wake <environment-id> --command "<cmd>"` (`--clear` removes it), and kept in
`banneret/machine-wake.json` in the state dir, readable by its owner alone. With a command set, **Continue on
another machine** shows **Wake** under that machine while it does not answer. A person's click runs the command on
the machine holding the link (2 minutes at most), then waits up to 3 minutes for the other machine to answer; if
it does not, the dialog shows the command to run by hand. Only a person's session can ask: `server.banneretMachineWake`
refuses agents and CLI sessions. With no command, nothing shows and no machine is asked
[apps/server/src/banneret/MachineWake.ts] [apps/web/src/banneret/HandoffWake.tsx].

### Confirmed devices

Pairing grants the device its assigned access immediately by default. Confirmation codes and prompts apply
only when a company role's [safeguards](safety.md#safeguards) turn on device confirmation.

Open **Settings → Sharing & access** and select a connected machine. The machine’s desktop app can
confirm or revoke pairings, including when it attaches to the local background service. The list groups
unconfirmed pairings by name and shows each device’s OS, IP address and last activity when available.

| State or action                   | Behaviour                                                                                                                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Confirm on this machine           | Confirms the exact pairing on this host. A device confirmation can also apply to pairings with the same device proof key. An agent link requires a decision for its exact pairing.                                        |
| Applied from another machine      | Shows **Confirmed on &lt;host&gt;, applied here** and grants the matching pairing the same authority as a local confirmation.                                                                                             |
| Remove confirmation               | Permanently withdraws the device identity or agent pairing. A new device key or agent pairing can receive a new confirmation.                                                                                             |
| Revoke stale                      | Removes unconfirmed, disconnected pairings after seven days of inactivity.                                                                                                                                                |
| Revoke all unconfirmed duplicates | Removes older, unconfirmed local desktop attach pairings immediately. A newer local desktop registration also removes them. Current and connected pairings, confirmed devices and open terminal challenges are protected. |

A paired device proves its signing key to the host. An agent link signs a fresh challenge that names the
destination environment and binds it to the OAuth pairing, so a host that receives the proof cannot replay it to
another. A link made by a Hub with an older proof counts as unproven until it is linked again. An already-confirmed incoming link can also prove its key with a challenge
bound to its current credential. A public key or an environment label alone grants no authority. Without the
device confirmation policy, no host asks for this proof: linked organization uses the key the pairing named,
and confirmations are neither signed nor exchanged.

Hosts apply decisions in receipt order after checking each signature against the owner keys they currently
trust. A relay preserves the signed record and carries no authority to approve it. A withdrawal takes effect
before the next record in the batch is checked. A withdrawal is final for its identity regardless of when a
confirmation was signed. A confirmed pairing that only later proves it is a withdrawn device loses its
confirmation at that moment.

The owner’s app delivers signed decisions automatically over its confirmed sessions. Linked hosts also exchange
deltas every 30 seconds. A confirmed one-way link can carry updates in both directions. Each exchange carries
up to 64 records and has a 1 MiB body limit, and a larger store crosses in further pages. Hosts retain signed
withdrawals and decisions for their own pairings. A relay keeps up to 128 other confirmations in memory and
forwards the original signed bytes.
**Agent decision.** Withdrawals are never pruned: a host that forgot one would accept the older confirmation
again.

A decision signed by a verified owner device can authorize the host’s shell key to sign withdrawals. Each
receiving host checks that authorization against its own trusted owner keys. A terminal withdrawal is saved
before the local credential is revoked.
[apps/server/src/banneret/ownerConfirmations.ts] [apps/server/src/banneret/ownerConfirmationState.ts]

When a host owner [opens a confirmation from a terminal](desktop-service-cli.md#cli), Sharing & access shows
which host requested it and the selected device’s code. [apps/web/src/banneret/PairedDevices.tsx]

### Worktrees

| Rule                        | Value                                                                                                                                                                                                                                                                                                                                       | Source                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Default place               | `<base dir>/worktrees`, so `~/.banneret/worktrees`                                                                                                                                                                                                                                                                                          | [apps/server/src/config.ts:166]                                                                       |
| Per-machine location        | **Settings → Worktrees → Worktree location** takes an absolute path; existing worktrees stay; cleanup covers old and new folders                                                                                                                                                                                                            | [docs/user/project-settings.md:33; apps/server/src/worktreesDirectory.ts:40]                          |
| Cleanup                     | on, with the shipped rules below; runs at start and every hour, and again when a cleanup setting changes                                                                                                                                                                                                                                    | [apps/server/src/storageCleanup.ts:2305-2325] [Janitor.ts:89-95, 633-662]                             |
| Cleanup triggers            | inactive N days (1–3650), N days after settling (0–3650), PR merged, thread deleted, settled with no commits beyond the default branch. Shipped on: inactive 7 days, settled 0 days, PR merged, thread deleted                                                                                                                              | [packages/contracts/src/settings.ts:1175-1200, 1372-1387] [Janitor.ts:89-95]                          |
| Kept always                 | active sessions, shared worktrees, worktrees with local changes per **Keep worktrees with local changes** (default "Uncommitted changes"), a paused rebase or merge, a detached HEAD with commits found nowhere else, a submodule with commits not on a remote                                                                              | [project-settings.md:41; storageCleanup.ts:772-801, 1022-1040]                                        |
| Never removed automatically | uncommitted changes, or untracked files Git does not ignore, whatever the setting above says; commits no remote-tracking ref holds; on Linux and macOS (and Windows when its check is on), a running process inside, or any doubt about one. A scratch folder (a thread without a project) stays while it holds anything but `node_modules` | [apps/server/src/banneret/worktrees/guard.ts:15-73] [apps/server/src/banneret/worktrees/processes.ts] |
| Branches                    | removal keeps the branch, so committed work survives on its branch                                                                                                                                                                                                                                                                          | [storageCleanup.ts:775]                                                                               |
| Per project                 | **Inherit**, **Off** or **Custom**                                                                                                                                                                                                                                                                                                          | [project-settings.md:38; settings.ts:1203-1208]                                                       |

Cleanup result per worktree: `removed`, `kept` (with a reason) or `failed`; each run records `automatic` or
`manual` [settings.ts:1361-1369]. Each removal is in the app server's log with its path and reason [Janitor.ts:146-157].

**Ignored files.** "Untracked files" in the rule above means untracked files Git does not ignore. Ignored files,
such as build output or `.env` copies, are removed with the worktree, as Git treats them as disposable
[guard.ts:15-31].

**Pushed, unmerged work** does not keep a worktree. Automatic cleanup never deletes a branch, so the commits stay
on the remote and on the local branch [guard.ts:15-38]. A squash-merged pull request whose remote branch was deleted
leaves commits that no remote-tracking ref holds, so that worktree is kept.

**Submodules.** Git removes a worktree with submodules only with `--force`, which skips its own look for unsaved
work. So right before that, the worktree and each checked-out submodule are looked at again, and a deinitialized
submodule folder that holds files keeps the worktree under every setting [apps/server/src/banneret/worktrees/guard.ts]
[apps/server/src/storageCleanup.ts].

**When it is checked.** While cleanup picks what to remove, again under the workspace lease, and right before
`git clean` or deleting a scratch folder. Under **Edited tracked files** `git clean` deletes ignored files only,
so a file created after the last check stays and `git worktree remove` refuses
[apps/server/src/storageCleanup.ts:962, 1308-1312, 1651, 1929-1933] [guard.ts:75-91].

**Running process.** Inside means its working directory, executable or an open file. Linux reads `/proc`, where
another user's processes cannot be read, and macOS uses `lsof`. Both systems delete a file that is open, so there
this check is what keeps a worktree in use [apps/server/src/banneret/worktrees/openFiles.macos.test.ts]. The
Windows check is off unless the server's environment has `BANNERET_WINDOWS_PROCESS_CHECK=1`, because it reads each
process's working directory from that process's memory, which antivirus or anti-cheat software may object to. On,
it counts a process whose working directory or executable is inside, or whose command line names the folder; it
does not see open files. Off, the
thread, terminal and provider session checks apply. The check changes nothing on any system
[apps/server/src/banneret/worktrees/processes.ts] [apps/server/src/banneret/worktrees/windowsProcesses.ts].

**An open file on Windows.** Most Windows programs stop others deleting a file they have open, so automatic
cleanup can stop partway through deleting a worktree. It then puts the missing tracked files back from Git, reports
the removal as failed, and removes the worktree on a later run once the file is closed. Ignored files deleted before
it stopped stay deleted. **Archive patch** and **Delete** move the worktree first, which Windows refuses while a
program has a file open or works in it, so they remove nothing and say to close the program
[apps/server/src/banneret/worktrees/guard.ts] [apps/server/src/banneret/worktrees/openFiles.windows.test.ts].

**A delete that stops partway.** A locked file or a read-only folder can do this on any system. Cleanup, **Archive
patch** and **Delete** all put the missing tracked files back from Git and report the failure. Cleanup of a task
folder does the same for each checkout in it. After **Archive patch** or **Delete**, the worktree is at its last
commit and its uncommitted changes are in the patch the message names
[apps/server/src/banneret/worktrees/Janitor.ts] [apps/server/src/banneret/worktrees/guard.ts]
[apps/server/src/banneret/worktrees/taskFolderPutBack.test.ts].

**Pull request merged or closed.** Thread settlement settles the thread through the provider-neutral pull request
lookup, and the settled rule then removes its worktree, unless the list above keeps it. Settlement leaves alone a
pinned thread, one with automatic settling turned off, and one whose settled state was set by hand. With no
automatic settling configured anywhere, it does not settle a person's thread
[apps/server/src/orchestration-v2/ThreadSettlementService.ts:158-189, 293-302].

**Shipped rules.** The janitor writes them into environment settings once, only when none of the worktree removal
rules is on. A marker in `userdata/banneret/worktree-janitor.json` keeps a later "off" off. When it writes them,
**Edited tracked files** is reset to **Uncommitted changes**, because it also deletes scratch-folder files. With an
unreadable marker file it writes nothing. An install that had every rule off gets cleanup on, because off was not
stored [Janitor.ts:633-662] [apps/server/src/banneret/worktrees/state.ts:9-36].

#### Kept worktrees

An idle worktree with uncommitted, untracked or unpushed work is a Needs you item once all its threads have been
idle longer than the project's inactive-days rule. No rule, no item. A deleted thread's worktree is asked about
too when **Remove with deleted threads** is on. Only linked worktrees in the managed folders are asked about, so
multi-repository task folders get none [apps/server/src/banneret/worktrees/Janitor.ts:223-299, 317-362].

Kept worktrees count toward **Needs you** in the active workspace. In Default, the sidebar entry appears
when something needs attention. Returning to the window rechecks readings older than 30 seconds, even
when the inbox is closed. The sidebar and inbox share a check per machine and workspace
[apps/web/src/banneret/WorktreeNeeds.tsx] [apps/web/src/banneret/useInboxSummary.ts].

| State     | When                                                                                                | Saved                     |
| --------- | --------------------------------------------------------------------------------------------------- | ------------------------- |
| not asked | in use, not idle long enough, or nothing unsaved                                                    | nothing                   |
| asking    | idle past the rule with unsaved work                                                                | nothing                   |
| quiet     | **Keep**, while the worktree's fingerprint (commit, branch, changed files with size and time) stays | the fingerprint, per path |

Any change moves quiet back to asking. After a restart the item is worked out again
[Janitor.ts:289-306, 355-359, 612-618].

**Archive patch** and **Delete** run one at a time under the workspace lease and need `settings:write`
[packages/contracts/src/banneretRpcScopes.ts:25-28]. Both leave ignored files unsaved, and the card says so. Order
[Janitor.ts:16-29, 454-593]:

| Step           | What it needs                                                                                                                            | If it stops here           |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| check          | same fingerprint; threads idle and not shared; no project checkout inside; no terminal, provider session or process; all fits in a patch | nothing changed            |
| set aside      | `git worktree move` to `<path>.banneret-removing`, where nothing opening it by its path can write                                        | nothing changed            |
| check the copy | the moved folder passes the same check                                                                                                   | moved back                 |
| save patch     | the patch replays to the same files; none is needed when a remote holds every commit and the tree is clean                               | moved back                 |
| check again    | the same check                                                                                                                           | moved back, patch kept     |
| clean          | every file still reads as the patch has it                                                                                               | moved back; patch holds it |
| remove         | `git worktree remove` without `--force`                                                                                                  | moved back, patch kept     |
| delete branch  | **Delete** only: no same-named remote branch, not a default branch, still at the saved commit                                            | branch stays               |

Submodules, nested repositories, hidden-index flags, a merge, rebase, cherry-pick, revert or bisect in progress,
and a locked worktree or index refuse both actions [apps/server/src/banneret/worktrees/archive.ts:80-137].

**Restart.** At start, before it resumes any thread, the app server moves back each `.banneret-removing` folder in
the managed folders whose own path is free, and has Git repair its record. When the path is taken, both folders
stay and the log names them. It does the same for a `.t3-process-probe` folder
[Janitor.ts:664-680, 711-717] [apps/server/src/banneret/worktrees/setAside.ts:13-14, 93-123].

The patch is one file under `<base dir>/archive/worktrees/`. The app does not delete it. It holds unpushed commits
(merges become one commit), then staged and uncommitted changes as further commits; ignored files are left out.
Its name ends in `-on-<base commit>` when it has a base commit. `git apply` restores the files; `git am` needs
`--keep-cr` when a file has CRLF line endings [archive.ts:186-306] [Janitor.ts:483-491].

#### Worktree disk

In **Settings → Worktrees → Disk use**, the app also lists the linked machines named by the selected
connected environments. It reads disk use directly from connected machines. For a machine known only
through a link, it asks the person to connect to see disk use.
[apps/web/src/banneret/WorktreeDiskSettings.tsx]

Free space comes from the file system holding the current worktree folder. The total walks every managed worktree
folder in the background, one walk at a time, reuses the result for 10 minutes, does not follow links and counts a
hard-linked file once [apps/server/src/banneret/worktrees/disk.ts:5-96] [Janitor.ts:682-696].

### Per-machine settings

T3 server settings live on each server environment, with per-project overrides: providers, thread rules,
worktree cleanup, scheduled tasks [docs/user/README.md:24]. Banneret adds, per machine: the join and sharing
choice per relay, and the chat memory switch "Use Banneret memory" for the selected machine (MEM's
[memory.md](memory.md)) [docs/banneret/enterprise.md:464-466].

## Interactions

| Call                                                                                                                                | Contract                                                               | Who                                |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------- |
| `server.banneretWorktreeNeeds`, `server.banneretWorktreeResolve`, `server.banneretWorktreeDisk` (app server calls, not relay calls) | [packages/contracts/src/banneretWorktrees.ts:1-72]                     | the web app, per connected machine |
| `GET /relay/v1/machines`                                                                                                            | `MachinesPage` of `Machine` [relay-v1/openapi.yaml:2375, 6243, 6273]   | signed device call                 |
| `DELETE /relay/v1/machines/{machineId}`                                                                                             | 204 / 403 / 404 [openapi.yaml:2404]                                    | signed device call                 |
| `POST /relay/v1/facts`                                                                                                              | `MachineFacts` inside the heartbeat [openapi.yaml:2432, 6125]          | every 30 s while joined            |
| Section `machines`, flag `revoke`                                                                                                   | advertised by the relay [relay internal/hub/enrolment/server.go:35-39] |                                    |

Remove flow:

1. The person opens **Machines…** and chooses **Remove**, then **Remove for good**.
2. The web app calls its own server (`enrolmentRpc.revokeMachine`), which signs `DELETE /machines/{id}`.
3. The relay checks visibility, then owner or `relay.admin`, stores `revokedAt` and notifies listeners
   [machines.go:172-176].
4. The app reloads the first page of the list [MachinesDialog.tsx:215-220].
5. The removed server's next signed call gets `token_revoked` and its join state becomes `revoked`.

## Mechanism and shipped defaults

| Setting or rule                                         | Kind                   | Shipped value                                                   | Where it is set                                            | Source                                                              |
| ------------------------------------------------------- | ---------------------- | --------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------- |
| Machine status window                                   | mechanism              | 90 s                                                            | relay constant `TeamSilent`                                | [relay internal/hub/store/relay_team.go:18]                         |
| Heartbeat interval                                      | mechanism              | 30 s                                                            | `healthIntervalMs`                                         | [Enrolment.ts:324]                                                  |
| See all machines                                        | mechanism (permission) | `hub.machinesAll`                                               | relay role config                                          | [machines.go:87]                                                    |
| Remove any machine                                      | mechanism (permission) | `relay.admin`                                                   | relay role config                                          | [machines.go:91]                                                    |
| Machine name visible to colleagues                      | default                | the person's sharing choice; else the office sharing default    | Team sharing                                               | [MachinesDialog.tsx:87-89]                                          |
| Worktree cleanup                                        | safety                 | on: PR merged, settled 0 days, inactive 7 days, deleted threads | Settings → Worktrees → Cleanup, per environment or project | [Janitor.ts:89-95]                                                  |
| Unsaved or unpushed work is never removed automatically | fixed rule             | always                                                          | none                                                       | [guard.ts:15-38]                                                    |
| Keep worktrees with local changes                       | safety                 | Uncommitted changes                                             | same                                                       | [settings.ts:1373-1375]                                             |
| Network access                                          | safety                 | localhost only                                                  | `banneret up --lan`                                        | [background-service.md:25]                                          |
| T3 Connect                                              | fixed rule             | off: no relay or Clerk keys at build time                       | release workflow env                                       | [.github/workflows/banneret-release.yml:104-107; maintaining.md:60] |
| Linked environments                                     | default                | off (Labs)                                                      | Settings → Labs                                            | [remote-access.md:76]                                               |

## Known gaps

- A wake command is offered only in **Continue on another machine**: not on the offline orchestrator line or the
  agent's move request card, and an agent's delegation never wakes a machine.
- No test reads worktree disk use on macOS or Windows, and no automatic CI job runs the worktree tests there:
  there are only the manual **Banneret macOS tests** and **Windows Tests** workflows. The macOS process check runs
  against real processes only where the tests run on a Mac.
  → [PRD-MACH-worktree-janitor](../prd/PRD-MACH-worktree-janitor.md)
- The Windows running-process check is off by default and never sees open files, so automatic cleanup there can
  delete the ignored files of a worktree a program is still using before an open file stops it.
- The settings schema's own default for each removal rule is off [packages/contracts/src/settings.ts:1376-1388], so
  a rule returned to that default is off, not the shipped value. The shipped values are written once, and changing
  the schema would turn cleanup back on for everyone who had turned it off.
- `docs/banneret/enterprise.md:434-436` says an Enterprise workspace refuses agent links between machines of
  different owners. No code does this.
- `sandbox` is always off from a personal server. No relay publishes the signed machine policy yet:
  [PRD-SAFE-signed-machine-policy](../prd/PRD-SAFE-signed-machine-policy.md).
- Fork docs and the relay README name a role as the one that sees and removes any machine; the code checks the
  permission `relay.admin`.
- Setup that updates between turns with drift reports is MEM's [skills-and-instructions.md](skills-and-instructions.md).

## Decisions

- [MACH-01 One machine is one joined server](../decisions/MACH-01-machine-is-a-joined-server.md)
