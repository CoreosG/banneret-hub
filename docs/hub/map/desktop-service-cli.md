# Desktop app, background service and CLI

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

Banneret Hub runs as one server per home directory. Three things can start that server:

- the **desktop app** (Electron), which starts its own bundled server;
- the **background service**, a per-user service that keeps the server running without a terminal;
- the **`banneret` command** (CLI), which runs a server in the foreground and manages the other two.

All three are upstream T3 Code with Banneret's identity. Only one server may own a home at a time. A SQLite
ownership lock enforces this [apps/server/src/serverOwnership.ts:172-182]. Browsers and the stock T3 phone app are
clients only.

## Parts

| Part               | Where it lives                                                                                        | Notes                                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop app        | `apps/desktop/**`; fork files in `apps/desktop/src/banneret/` (`dataDir.ts`, `downloadSaveDialog.ts`) | Builds for Windows x64 (NSIS), Linux x64 (AppImage), macOS arm64 (dmg), all unsigned [.github/workflows/banneret-release.yml:172-243, 307-309] |
| Desktop home check | `apps/desktop/src/backend/DesktopHomeOwner.ts`                                                        | Reads the ownership lock before starting the bundled server                                                                                    |
| Background service | `apps/server/src/cloud/bootService.ts`, `apps/server/src/serviceLauncher.ts`                          | systemd user unit, launchd agent or Windows scheduled task                                                                                     |
| Service launcher   | `apps/server/src/serviceLauncher.ts`                                                                  | A stable launcher that owns the runtime and applies updates [docs/internals/07_server-updates.md:3-15]                                         |
| CLI                | `apps/server/src/binCli.ts`, `apps/server/src/cli/*.ts`                                               | Renamed from `t3` to `banneret` at build time [docs/banneret/maintaining.md:97-99]                                                             |
| Installers         | generated `install.sh`, `install.ps1`                                                                 | Made from upstream's by `scripts/banneret/make-install-scripts.mjs`                                                                            |
| Identity rewrite   | `scripts/banneret/brand.mjs`, `serverPack.ts`, `desktopIdentity.ts`                                   | Build-time rename of name, variables, scheme and command                                                                                       |
| Phone access       | stock T3 phone app                                                                                    | Pairs directly; Banneret ships no phone app [docs/banneret/maintaining.md:62-64]                                                               |

## Behaviour

### Identity

| Item                | Value                                                                                                                   | Source                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| App name            | Banneret Hub                                                                                                            | [maintaining.md:51]                                                                   |
| App id              | `com.coreosg.banneret-hub`                                                                                              | [maintaining.md:52; scripts/build-desktop-artifact.ts:68]                             |
| Home (base dir)     | `~/.banneret`, or `BANNERET_HOME`                                                                                       | [apps/server/src/os-jank.ts:277-280; apps/desktop/src/app/DesktopStatePaths.ts:13-20] |
| Command             | `banneret`; the runtime file inside `~/.banneret/runtime/versions/<v>/` keeps the name `t3`                             | [maintaining.md:54]                                                                   |
| Default port        | 3793                                                                                                                    | [apps/server/src/config.ts:30]                                                        |
| Link scheme         | `banneret://` (`banneret-dev://` in development)                                                                        | [maintaining.md:56; scripts/banneret/brand.mjs:43]                                    |
| Service names       | systemd `banneret-hub.service`; launchd `com.coreosg.banneret-hub.service`; Windows task `banneret-hub-<domain>-<user>` | [apps/server/src/cloud/bootService.ts:61-65; apps/server/src/serviceLauncher.ts:808]  |
| Process title       | `banneret`                                                                                                              | [maintaining.md:59; brand.mjs:113-135]                                                |
| Desktop data folder | `banneret-hub` under the user's data home                                                                               | [apps/desktop/src/banneret/dataDir.ts:2]                                              |
| Discovery paths     | upstream's `/.well-known/t3/environment` and `/.well-known/t3/desktop-readiness`, kept on purpose                       | [maintaining.md:60-67]                                                                |

The build renames upstream variables that would point at official T3 state: `T3CODE_HOME` becomes
`BANNERET_HOME`, and likewise the install bin dir, CLI path, thread id, LAN switch, release base URL, version,
channel and the two service variables [brand.mjs:22-41]. The full list is `ENV_RENAMES`.

### Home layout

| Path under the base dir                         | What                                                                              | Source                                            |
| ----------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------- |
| `userdata/` (state dir; `dev/` for dev servers) | database `statev2.sqlite`, settings, logs, attachments, secrets, `environment-id` | [config.ts:150-180]                               |
| `userdata/server-owner.sqlite`                  | ownership lock                                                                    | [serverOwnership.ts:172]                          |
| `userdata/server-runtime.json`                  | pid, port, `serviceManaged`, `serverVersion` of the server that owns the home     | [config.ts:178; DesktopHomeOwner.ts:16-22]        |
| `userdata/banneret/relays/<hash>.json`          | one state file per joined relay                                                   | [apps/server/src/banneret/relay/Enrolment.ts:2-6] |
| `worktrees/`                                    | thread worktrees                                                                  | [config.ts:166]                                   |
| `runtime/versions/<v>/`                         | installed runtimes                                                                | [maintaining.md:54]                               |
| `service.env`                                   | `KEY=VALUE` for the service; survives installs and updates                        | [docs/user/background-service.md:27-37]           |

### Ownership lock

The lock is an exclusive transaction on `server-owner.sqlite`, held for the server's lifetime
[serverOwnership.ts:175-182]. A second server on the same home refuses to start; nothing is stopped
[serverOwnership.ts:51].

The desktop app checks the lock before it starts its bundled server [apps/desktop/src/app/DesktopApp.ts:238-253]:

| State    | Event                                         | Next                                                                                |
| -------- | --------------------------------------------- | ----------------------------------------------------------------------------------- |
| checking | lock free (read not refused with SQLITE_BUSY) | start bundled server                                                                |
| checking | lock held                                     | poll every 250 ms for up to the quit timeout + 3 s [DesktopHomeOwner.ts:63-79]      |
| polling  | lock frees in time                            | start bundled server                                                                |
| polling  | grace ends, still held                        | error box "This T3 home is unavailable" (shown as Banneret Hub), then the app quits |

The error text names the owning server (pid, port, version) and says to stop the service with `banneret service
uninstall` or to use a separate home and pair with it [DesktopHomeOwner.ts:95-136]. The check is skipped when the
app runs only a WSL backend [DesktopApp.ts:240].

With **Settings → Environments → Local environment** off, the desktop app starts no local server and works as a
client of other environments [apps/desktop/src/settings/DesktopAppSettings.ts:72; docs/user/remote-access.md:95-97].
A background service on the same home can then be added as an environment.

### Background service

Commands [apps/server/src/cli/service.ts:491-500]:

| Command                                     | Does                                                                                                                        | Notes                                                               |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `banneret service install`                  | install and start, or repair                                                                                                | `--allow-downgrade` to replace a newer service [service.ts:236-270] |
| `banneret service restart`                  | restart; picks up an installed but not running version                                                                      | [service.ts:294]                                                    |
| `banneret service uninstall`                | stop and remove from startup                                                                                                | [service.ts:321]                                                    |
| `banneret service status`                   | status, log path and health problems                                                                                        | [service.ts:348]                                                    |
| `banneret service protect [--undo] [--yes]` | protect the server from agents under memory pressure; Linux with systemd; asks for sudo; can also protect Tailscale and SSH | [service.ts:384-400; background-service.md:47-55]                   |
| `banneret service update`                   | unlisted; repairs and points at `banneret update`                                                                           | [service.ts:271-292]                                                |

There is no `stop` or `start`. See Known gaps.

Service problems reported by `status` [bootService.ts:664-700]:

| Problem                    | Meaning                                  | Fix shown                                     |
| -------------------------- | ---------------------------------------- | --------------------------------------------- |
| `user-manager-unavailable` | systemd user manager not reachable       | check `systemctl --user status`               |
| `linger-unavailable`       | cannot read lingering                    | check `loginctl show-user`                    |
| `linger-disabled`          | stops at logout, not started at boot     | `sudo loginctl enable-linger`                 |
| `service-disabled`         | not enabled at start                     | `banneret service install`                    |
| `service-stopped`          | not running                              | read the log, then `banneret service install` |
| `restart-pending`          | newer version installed, old one running | `banneret service restart`                    |

Platform rules [background-service.md:39-43]: Linux needs systemd user services with lingering; macOS starts at
login and stops at logout; Windows runs windowless via Task Scheduler while signed in and restarts on exit.

`service.env` cannot override `PATH`, the home variable or the two service variables
[background-service.md:36].

### CLI

`banneret` keeps every upstream command [apps/server/src/binCli.ts:72-121]:

| Group                   | Commands                                                                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run and connect         | `banneret [path]`, `start`, `serve`, `app`, `up`, `status`, `pair`                                                                                   |
| Service and updates     | `service`, `update [version]`, `install`, `uninstall`                                                                                                |
| Work                    | `thread`, `project`, `workflow`                                                                                                                      |
| Environments and access | `environment`, `auth`, `theme`, `policy`                                                                                                             |
| Diagnostics             | `doctor`, `browser setup`, `trace summary`, `triage`, `feedback`                                                                                     |
| T3 Connect              | `connect` is unlisted and fails with "T3 Connect commands are unavailable: this build is missing T3 Connect public configuration." [binCli.ts:47-70] |

The fork adds no new commands. `banneret pair` prints a pairing link and code; it is also how a seat joins
[docs/banneret/enterprise.md:46-50].

### Installing the command

1. `install.sh` (or `install.ps1`) downloads the CLI archive from the latest GitHub release of
   `CoreosG/banneret-hub` [scripts/banneret/make-install-scripts.mjs:17-36].
2. It links `banneret` into `~/.local/bin` (or `BANNERET_INSTALL_BIN_DIR`) [apps/server/src/cli/install.ts:71-75].
3. If that folder is not on PATH, it prints a one-line command that appends it to the shell profile
   (zsh, bash except on macOS, fish), or tells the person to add it [scripts/install.sh:362-397;
   install.ts:178-221]. It never edits the profile itself.
4. On Windows it prints a PowerShell line for the current window only [install.ts:181-185].

A `banneret` found earlier on PATH wins; the installer says so [install.ts:152-176]. The desktop app sets up the
command on first launch and offers **Add to PATH** under **Settings → About** [docs/user/install.md:64].

### Desktop app specifics

- Desktop updates come from GitHub releases (see [updates-and-releases.md](updates-and-releases.md)).
- **Save As:** a download opens the system Save As dialog in the desktop app [docs/banneret/enterprise.md:301-302;
  apps/desktop/src/banneret/downloadSaveDialog.ts].
- Releases are unsigned: Windows needs **More info → Run anyway**; macOS needs
  `xattr -dr com.apple.quarantine "/Applications/Banneret Hub.app"` once [banneret-release.yml:308-309].

### Phones

The stock T3 phone app pairs with the server over LAN or Tailscale by QR or HTTP(S) pairing URL
[docs/banneret/mobile.md:1-3; maintaining.md:89]. CI checks that the stock client pinned at upstream v0.1.13
pairs, opens a company project thread, sends a message and answers a provider request against the built server
[maintaining.md:15; scripts/banneret/mobile/check.sh:3-4]. Fork phone builds can opt in to T3 Connect, push
(`EXPO_PUBLIC_BANNERET_MOBILE_PUSH=1`) and crash reports (`EXPO_PUBLIC_BANNERET_CRASH_REPORTS=1`); releases do not
[mobile.md:7-10].

### Identity checks

| Check                     | Fails when                                                                                                                                                                                                                      | Source                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `check-identity.mjs`      | shipped source names official T3 identity (`~/.t3`, `com.t3tools.*`, `pingdotgg/t3code`, `t3` launcher, `t3code://`, official hosts, "t3 command") beyond `identity-baseline.json`; bundled files are checked after the rewrite | [scripts/banneret/check-identity.mjs:19-37]                  |
| `brand.test.ts`           | a rewrite rule stops matching, or the installer text changed                                                                                                                                                                    | [maintaining.md:10, 13]                                      |
| `identity-bundle.test.ts` | the built server does not show the shipped values                                                                                                                                                                               | [maintaining.md:91-93]                                       |
| Rewrite anchors           | an anchored rule finds no match; the build fails and names the file                                                                                                                                                             | [brand.mjs:120-126; scripts/banneret/egress/brand.mjs:70-82] |

`--update` accepts reviewed hits into the baseline [check-identity.mjs:5].

## Interactions

- The desktop app and the CLI find the running owner through `server-runtime.json` and the lock.
- `banneret update` and the service launcher: see [updates-and-releases.md](updates-and-releases.md).
- Joining a relay is RELAY's [workspaces-and-enrolment.md](workspaces-and-enrolment.md).

## Mechanism and shipped defaults

| Setting or rule              | Kind       | Shipped value                           | Where it is set                     | Source                         |
| ---------------------------- | ---------- | --------------------------------------- | ----------------------------------- | ------------------------------ |
| One server per home          | safety     | always on                               | ownership lock                      | [serverOwnership.ts:172-182]   |
| Home                         | default    | `~/.banneret`                           | `BANNERET_HOME`                     | [os-jank.ts:279]               |
| Port                         | default    | 3793                                    | `--port`, `service.env`             | [config.ts:30]                 |
| Bind address                 | safety     | localhost                               | `banneret up --lan`, `BANNERET_LAN` | [background-service.md:25]     |
| Local environment in desktop | default    | on                                      | Settings → Environments             | [DesktopAppSettings.ts:72]     |
| Desktop home release grace   | mechanism  | quit timeout + 3 s, polled every 250 ms | code                                | [DesktopHomeOwner.ts:63-65]    |
| PATH line                    | mechanism  | printed, never written                  | installer                           | [install.sh:362-397]           |
| T3 Connect                   | fixed rule | off in releases                         | build env                           | [banneret-release.yml:104-107] |

## Known gaps

- The desktop app quits when a background service owns the home instead of using it:
  [PRD-MACH-desktop-attaches-to-service](../prd/PRD-MACH-desktop-attaches-to-service.md).
- No `banneret service stop` / `start`; the PATH line is printed, not offered:
  [PRD-MACH-service-stop-start-and-path](../prd/PRD-MACH-service-stop-start-and-path.md).
- The public user docs (`docs/user/*.md`) are upstream text: they say `t3`, `~/.t3`, `t3code-<domain>-<user>`,
  telemetry on and T3 Connect recommended.

## Decisions

- [MACH-02 Keep upstream's commands and discovery paths, rename identity at build time](../decisions/MACH-02-identity-rewrite-at-build-time.md)
