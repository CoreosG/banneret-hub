# Machines and environments

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

A **machine** is one Banneret Hub server that has joined a relay. The whole server joins, whichever workspace is
active [docs/banneret/enterprise.md:64-65]. Removing or revoking a machine takes away that one server's device
token; it does not touch other machines or the physical host.

An **environment** is T3 Code's word for one server a client is connected to. Banneret Hub keeps T3's environment
model unchanged: an environment keeps its id across restarts and address changes [docs/internals/05_remote.md:7-12].
The word "environment" is used only where T3's own UI says it (Settings → Environments, Linked environments).

A server that has not joined any relay is still an environment but not a machine. It never contacts a relay
[docs/banneret/enterprise.md:65; docs/banneret/privacy.md:11-18].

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
| `poolHostId`        | only when `BANNERET_POOL_HOST_ID` is set and matches `^[A-Za-z0-9_-]{1,64}$` | [Enrolment.ts:275-277]                                                                     |

The relay sets the machine's owner (from the token) and the last-heard time (from receipt). A machine cannot report either
[relay-v1/README.md:167-168]. The heartbeat runs every 30 seconds while the machine is joined
[Enrolment.ts:324]. What else the heartbeat carries (activity and usage facts) is RELAY's
[relay.md](relay.md).

### Machine status

The relay derives a machine's status; the app shows it [apps/web/src/banneret/MachinesDialog.tsx:42-45].

| Status (UI text) | Condition                                                                                                                               | Stored where             |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Connected        | not revoked, and last heard less than 90 s ago [relay internal/hub/enrolment/machines.go:92; relay internal/hub/store/relay_team.go:18] | derived on each read     |
| Not heard from   | not revoked, never heard or heard 90 s ago or more                                                                                      | derived on each read     |
| Removed          | `revokedAt` set                                                                                                                         | relay store (persistent) |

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
| This machine                            | never offered for removal from itself; it leaves instead                                                                                                                                            | [MachinesDialog.tsx:271]                         |
| Outside collaborators                   | see only their own machines unless they hold `hub.machinesAll`                                                                                                                                      | [MachinesDialog.tsx:232-238]                     |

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

Open it from the workspace switcher in an Enterprise workspace: **Machines…** [docs/banneret/enterprise.md:84-89].

- **Your machines** lists every connected environment with its join state for this relay. Each row offers
  **Join**, **View join…** (pending, with its confirm code) or **Leave** [MachinesDialog.tsx:79-137].
- A row says "Update Banneret Hub on <label>." when that server is too old for the relay calls
  [MachinesDialog.tsx:81-100].
- A joined row states the sharing choice: name and agents visible, agents only, or hidden
  [MachinesDialog.tsx:103-112]. The office sharing default applies when the person set none.
- **Company machines** lists the relay's machine records with owner, kind, hostname and status, plus live
  resources for the viewer's own machines [MachinesDialog.tsx:160-300].
- **Remove** asks once more ("Remove for good") before it revokes [MachinesDialog.tsx:271-283].

**Leave** has two modes [MachinesDialog.tsx:303-387]:

| Mode     | Button                   | What happens                                                                                                                                                                                 |
| -------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `revoke` | Leave                    | Tells the relay, then stops contacting it. Projects return to Personal unless another machine keeps the workspace.                                                                           |
| `forget` | Forget this machine here | Only offered when the relay cannot be reached or setup cannot finish. Drops local state; someone with `relay.admin` must remove the record on the relay [docs/banneret/enterprise.md:91-93]. |

A machine can join several relays. Each relay gets its own Enterprise workspace, key, token and state file
[docs/banneret/enterprise.md:67-71; Enrolment.ts:2-6].

### Machine resources

The app reads resources from the viewer's own machine through its own server, every 15 seconds while the row is
visible [MachineResources.tsx:12-33]. The relay never measures a person's machine. Readings: disk and inode
meters, memory with floor and OOM kills, CPU quota and throttling, pids, pressure [banneretResources.ts:18-33].
On macOS and Windows the own reading is "not measured" (`notMeasured: macos | windows`) [banneretResources.ts:10].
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
| Pairing                     | one-time pairing URL or QR from `banneret pair`; the link scheme is `banneret://pair` | [docs/banneret/maintaining.md:56, 82-89]                  |
| Phones                      | the stock T3 phone app pairs directly over LAN or Tailscale                           | [docs/banneret/mobile.md:1-3]                             |

The Hub reads its own machine's Tailscale login, if `tailscale status --json` answers within 3 s, and offers it at
join as an optional second factor [apps/server/src/banneret/relay/tailscaleLogin.ts:16-31; Enrolment.ts:1947].
Whether a relay requires it is RELAY's [workspaces-and-enrolment.md](workspaces-and-enrolment.md).

### Linked environments

Linked environments (T3 Labs, beta) let agents on one machine launch, message and manage threads on another
[remote-access.md:72-85]. Both machines must turn on **Settings → Labs → Linked environments**. A link needs a
fresh pairing code from the target, is one-way, does not chain and expires after 30 days unused. Agents never get
more than the link's access level [docs/user/remote-access.md:76-80; docs/internals/05_remote.md:28-30].

A shared-machine seat is reached this way: an SSH port forward, then a link to the forwarded address with a code
from `banneret pair` on the seat [docs/banneret/enterprise.md:46-50].

### Worktrees

| Rule                 | Value                                                                                                                                                                                                                                                          | Source                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Default place        | `<base dir>/worktrees`, so `~/.banneret/worktrees`                                                                                                                                                                                                             | [apps/server/src/config.ts:166]                                              |
| Per-machine location | **Settings → Worktrees → Worktree location** takes an absolute path; existing worktrees stay; cleanup covers old and new folders                                                                                                                               | [docs/user/project-settings.md:33; apps/server/src/worktreesDirectory.ts:40] |
| Cleanup              | off by default; runs at start, on change and every hour when on                                                                                                                                                                                                | [project-settings.md:38; storageCleanup.ts:2298]                             |
| Cleanup triggers     | inactive N days (1–3650), N days after settling (0–3650), PR merged, thread deleted, settled with no commits beyond the default branch                                                                                                                         | [packages/contracts/src/settings.ts:1175-1200, 1372-1387]                    |
| Kept always          | active sessions, shared worktrees, worktrees with local changes per **Keep worktrees with local changes** (default "Uncommitted changes"), a paused rebase or merge, a detached HEAD with commits found nowhere else, a submodule with commits not on a remote | [project-settings.md:41; storageCleanup.ts:771-800, 1021-1039]               |
| Branches             | removal keeps the branch, so committed work survives on its branch                                                                                                                                                                                             | [storageCleanup.ts:774]                                                      |
| Per project          | **Inherit**, **Off** or **Custom**                                                                                                                                                                                                                             | [project-settings.md:38; settings.ts:1203-1208]                              |

Cleanup result per worktree: `removed`, `kept` (with a reason) or `failed`; each run records `automatic` or
`manual` [settings.ts:1361-1369].

### Per-machine settings

T3 server settings live on each server environment, with per-project overrides: providers, thread rules,
worktree cleanup, scheduled tasks [docs/user/README.md:24]. Banneret adds, per machine: the join and sharing
choice per relay, and the chat memory switch "Use Banneret memory" for the selected machine (MEM's
[memory.md](memory.md)) [docs/banneret/enterprise.md:458-460].

## Interactions

| Call                                    | Contract                                                               | Who                     |
| --------------------------------------- | ---------------------------------------------------------------------- | ----------------------- |
| `GET /relay/v1/machines`                | `MachinesPage` of `Machine` [relay-v1/openapi.yaml:2371, 6162, 6192]   | signed device call      |
| `DELETE /relay/v1/machines/{machineId}` | 204 / 403 / 404 [openapi.yaml:2400]                                    | signed device call      |
| `POST /relay/v1/facts`                  | `MachineFacts` inside the heartbeat [openapi.yaml:2428, 6044]          | every 30 s while joined |
| Section `machines`, flag `revoke`       | advertised by the relay [relay internal/hub/enrolment/server.go:35-39] |                         |

Remove flow:

1. The person opens **Machines…** and chooses **Remove**, then **Remove for good**.
2. The web app calls its own server (`enrolmentRpc.revokeMachine`), which signs `DELETE /machines/{id}`.
3. The relay checks visibility, then owner or `relay.admin`, stores `revokedAt` and notifies listeners
   [machines.go:172-176].
4. The app reloads the first page of the list [MachinesDialog.tsx:213-218].
5. The removed server's next signed call gets `token_revoked` and its join state becomes `revoked`.

## Mechanism and shipped defaults

| Setting or rule                    | Kind                   | Shipped value                                                | Where it is set                | Source                                                              |
| ---------------------------------- | ---------------------- | ------------------------------------------------------------ | ------------------------------ | ------------------------------------------------------------------- |
| Machine status window              | mechanism              | 90 s                                                         | relay constant `TeamSilent`    | [relay internal/hub/store/relay_team.go:18]                         |
| Heartbeat interval                 | mechanism              | 30 s                                                         | `healthIntervalMs`             | [Enrolment.ts:324]                                                  |
| See all machines                   | mechanism (permission) | `hub.machinesAll`                                            | relay role config              | [machines.go:87]                                                    |
| Remove any machine                 | mechanism (permission) | `relay.admin`                                                | relay role config              | [machines.go:91]                                                    |
| Machine name visible to colleagues | default                | the person's sharing choice; else the office sharing default | Team sharing                   | [MachinesDialog.tsx:86-88]                                          |
| Worktree cleanup                   | default                | off                                                          | Settings → Worktrees → Cleanup | [settings.ts:1372-1387]                                             |
| Keep worktrees with local changes  | safety                 | Uncommitted changes                                          | same                           | [settings.ts:1373-1375]                                             |
| Network access                     | safety                 | localhost only                                               | `banneret up --lan`            | [background-service.md:25]                                          |
| T3 Connect                         | fixed rule             | off: no relay or Clerk keys at build time                    | release workflow env           | [.github/workflows/banneret-release.yml:104-107; maintaining.md:58] |
| Linked environments                | default                | off (Labs)                                                   | Settings → Labs                | [remote-access.md:76]                                               |

## Known gaps

- Worktree cleanup ships off, has no Needs-you card for kept worktrees and no disk line per machine:
  [PRD-MACH-worktree-janitor](../prd/PRD-MACH-worktree-janitor.md).
- `docs/banneret/enterprise.md:428-430` says an Enterprise workspace refuses agent links between machines of
  different owners. No code does this.
- `policyFingerprint` and `sandbox` are always null/off from a personal server; the signed machine policy is not
  built: [PRD-SAFE-signed-machine-policy](../prd/PRD-SAFE-signed-machine-policy.md).
- Fork docs and the relay README name a role as the one that sees and removes any machine; the code checks the
  permission `relay.admin`.
- Setup that updates between turns with drift reports is MEM's [skills-and-instructions.md](skills-and-instructions.md).

## Decisions

- [MACH-01 One machine is one joined server](../decisions/MACH-01-machine-is-a-joined-server.md)
