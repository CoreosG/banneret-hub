# Desktop app, background service and CLI

**Status:** Approved · 2026-12-01

> Reflects fork `3435387e59` and relay `10097e3ab`. Map = shipped and approved.

## What it is

Banneret Hub runs as one server per home directory. Three things can start that server:

- the **desktop app** (Electron), which starts its own bundled server;
- the **background service**, a per-user service that keeps the server running without a terminal;
- the **`banneret` command** (CLI), which runs a server in the foreground and manages the other two.

All three are upstream T3 Code with Banneret's identity. Only one server may own a home at a time. A SQLite
ownership lock enforces this [apps/server/src/serverOwnership.ts:172-182]. Browsers and the stock T3 phone app are
clients only.

## Parts

| Part               | Where it lives                                                                                                                                                    | Notes                                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop app        | `apps/desktop/**`; fork files in `apps/desktop/src/banneret/` (`dataDir.ts`, `downloadSaveDialog.ts`)                                                             | Builds for Windows x64 (NSIS), Linux x64 (AppImage), macOS arm64 (dmg), all unsigned [.github/workflows/banneret-release.yml:172-243, 307-309] |
| Saved connections  | `apps/desktop/src/banneret/connectionCatalogFile.ts`                                                                                                              | On macOS, a mode 0600 file instead of Electron safeStorage; other platforms keep upstream's store                                              |
| Chromium switches  | `apps/desktop/src/banneret/chromiumSwitches.ts`                                                                                                                   | macOS: mock keychain, so no keychain item is read. Windows: no native occlusion detection. One line in `main.ts`                               |
| Desktop home check | `apps/desktop/src/backend/DesktopHomeOwner.ts`                                                                                                                    | Reads the ownership lock before starting the bundled server                                                                                    |
| Service attach     | `apps/desktop/src/banneret/` (`serviceAttach.ts`, `serviceWatch.ts`, `serviceAuth.ts`); web `apps/web/src/banneret/attachedServer.ts`, `BackgroundServiceRow.tsx` | Lets the desktop app use a server it did not start                                                                                             |
| Service control    | `apps/server/src/banneret/service/` (`serviceControl.ts`, `pathOffer.ts`, `startAtSignIn.ts`)                                                                     | `service stop`, `start` and the stopped report; the PATH offer                                                                                 |
| Background service | `apps/server/src/cloud/bootService.ts`, `apps/server/src/serviceLauncher.ts`                                                                                      | systemd user unit, launchd agent or Windows scheduled task                                                                                     |
| Service launcher   | `apps/server/src/serviceLauncher.ts`                                                                                                                              | A stable launcher that owns the runtime and applies updates [docs/internals/07_server-updates.md:3-15]                                         |
| CLI                | `apps/server/src/binCli.ts`, `apps/server/src/cli/*.ts`                                                                                                           | Renamed from `t3` to `banneret` at build time [docs/banneret/maintaining.md:106-108]                                                           |
| Installers         | generated `install.sh`, `install.ps1`                                                                                                                             | Made from upstream's by `scripts/banneret/make-install-scripts.mjs`                                                                            |
| Identity rewrite   | `scripts/banneret/brand.mjs`, `serverPack.ts`, `desktopIdentity.ts`                                                                                               | Build-time rename of name, variables, scheme and command                                                                                       |
| Phone access       | stock T3 phone app                                                                                                                                                | Pairs directly; Banneret ships no phone app [docs/banneret/maintaining.md:64-66]                                                               |

## Behaviour

### Identity

| Item                  | Value                                                                                                                                                                                                  | Source                                                                                                                                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App name              | Banneret Hub                                                                                                                                                                                           | [maintaining.md:53]                                                                                                                                                                                                                                                                                   |
| App id                | `com.coreosg.banneret-hub`                                                                                                                                                                             | [maintaining.md:54; scripts/build-desktop-artifact.ts:68]                                                                                                                                                                                                                                             |
| Home (base dir)       | `~/.banneret`, or `BANNERET_HOME`                                                                                                                                                                      | [apps/server/src/os-jank.ts:277-280; apps/desktop/src/app/DesktopStatePaths.ts:13-20]                                                                                                                                                                                                                 |
| Command               | `banneret`; the runtime file inside `~/.banneret/runtime/versions/<v>/` keeps the name `t3`                                                                                                            | [maintaining.md:56]                                                                                                                                                                                                                                                                                   |
| Default port          | 3793                                                                                                                                                                                                   | [apps/server/src/config.ts:30]                                                                                                                                                                                                                                                                        |
| Link scheme           | `banneret://` (`banneret-dev://` in development)                                                                                                                                                       | [maintaining.md:58; scripts/banneret/brand.mjs:43]                                                                                                                                                                                                                                                    |
| macOS background item | `Banneret Hub`: the launch agent starts the script `<home>/runtime/Banneret Hub`, which runs the runtime in the same process, so Login Items lists that name; the plist also names the app's bundle id | [apps/server/src/banneret/service/loginItem.ts] [bootService.ts, `renderBootServicePlist`]. Only `service install` and `banneret update` write the plist; the launcher's own update repoints the version in it. A missing script makes the service not current, and `service install` writes it again |
| Service names         | systemd `banneret-hub.service`; launchd `com.coreosg.banneret-hub.service`; Windows task `banneret-hub-<domain>-<user>`                                                                                | [apps/server/src/cloud/bootService.ts:62-66; apps/server/src/serviceLauncher.ts:808]                                                                                                                                                                                                                  |
| Process title         | `banneret`                                                                                                                                                                                             | [maintaining.md:61; brand.mjs:113-135]                                                                                                                                                                                                                                                                |
| Desktop data folder   | `banneret-hub` under the user's data home                                                                                                                                                              | [apps/desktop/src/banneret/dataDir.ts:2]                                                                                                                                                                                                                                                              |
| Discovery paths       | upstream's `/.well-known/t3/environment` and `/.well-known/t3/desktop-readiness`, kept on purpose                                                                                                      | [maintaining.md:62-69]                                                                                                                                                                                                                                                                                |

The build renames upstream variables that would point at official T3 state: `T3CODE_HOME` becomes
`BANNERET_HOME`, and likewise the install bin dir, CLI path, thread id, LAN switch, release base URL, version,
channel and the two service variables [brand.mjs:22-41]. The full list is `ENV_RENAMES`.

### Home layout

| Path under the base dir                         | What                                                                                                      | Source                                                  |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `userdata/` (state dir; `dev/` for dev servers) | database `statev2.sqlite`, settings, logs, attachments, secrets, `environment-id`                         | [config.ts:150-180]                                     |
| `userdata/server-owner.sqlite`                  | ownership lock                                                                                            | [serverOwnership.ts:172]                                |
| `userdata/server-runtime.json`                  | pid, port, `serviceManaged`, `serverVersion` of the server that owns the home                             | [config.ts:178; DesktopHomeOwner.ts:16-22]              |
| `userdata/connection-catalog.json`              | the desktop app's saved connections. On macOS plain JSON, mode 0600; elsewhere encrypted with safeStorage | [apps/desktop/src/banneret/connectionCatalogFile.ts]    |
| `userdata/banneret/relays/<hash>.json`          | one state file per joined relay                                                                           | [apps/server/src/banneret/relay/Enrolment.ts:2-6]       |
| `userdata/banneret/worktree-janitor.json`       | whether the shipped cleanup rules were written, and the worktrees their owner chose to keep               | [apps/server/src/banneret/worktrees/state.ts:9-24]      |
| `worktrees/`                                    | thread worktrees                                                                                          | [config.ts:166]                                         |
| `archive/worktrees/`                            | patches saved before a kept worktree was removed                                                          | [apps/server/src/banneret/worktrees/Janitor.ts:487-491] |
| `runtime/versions/<v>/`                         | installed runtimes                                                                                        | [maintaining.md:56]                                     |
| `service.env`                                   | `KEY=VALUE` for the service; survives installs and updates                                                | [docs/user/background-service.md:27-37]                 |
| `jobs/<hash>/`                                  | one log and one record per job                                                                            | [apps/server/src/banneret/jobs/Jobs.ts]                 |

Thread deletion removes the thread's current and rotated provider event files, drops buffered records for
that thread, and releases its log state. Global provider logs follow their normal rotation and retention.

### Ownership lock

The lock is an exclusive transaction on `server-owner.sqlite`, held for the server's lifetime
[serverOwnership.ts:175-182]. A second server on the same home refuses to start; nothing is stopped
[serverOwnership.ts:51].

### The desktop app and a held home

Before it starts its bundled server, the desktop app looks for another server on its home
[apps/desktop/src/app/DesktopApp.ts:241-262]. A development app, and an app whose only backend is WSL, do not
attach and start as upstream does [apps/desktop/src/banneret/serviceAttach.ts, `decide`]. **Attaching** means the app
uses the other server as its local environment and starts none of its own. It is automatic for the background
service and has no setting [serviceAttach.ts, `decide`, `attach`].

| Home                                                                                                                                                      | Result                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| free                                                                                                                                                      | the app starts its bundled server                                                                      |
| held by the background service (`serviceManaged`) that answers with this home's environment id and the app's protocol version                             | attached, with no wait for the release grace and no error box                                          |
| held by the background service that gives no answer within 15 s, another environment id or another protocol version, or no sign-in                        | error box "Banneret Hub could not use the server on this computer" with the reason, then the app quits |
| held by another server, and freed within the release grace (quit timeout + 3 s, polled every 250 ms) [apps/desktop/src/backend/DesktopHomeOwner.ts:63-79] | the app starts its bundled server                                                                      |
| held by another server that answers                                                                                                                       | **Connect to it** or **Quit**                                                                          |
| held by another server that does not answer                                                                                                               | upstream's error box "This T3 home is unavailable" (shown as Banneret Hub), then the app quits         |
| held, with no owner record after the grace                                                                                                                | up to 3 more minutes for the record, written once the database is open; then upstream's check          |
| free, then taken while the app's own server was starting                                                                                                  | the app relaunches and attaches. With the home free again, upstream's "unavailable" box                |

[serviceAttach.ts, `OWNER_RECORD_WAIT`, `probeUntilAnswering`, `awaitOwnerRecord`, `decide`]
[apps/desktop/src/banneret/homeTaken.ts] [apps/desktop/src/backend/DesktopBackendPool.ts, `onStateDirOwned`]

- **Address.** The app connects to `127.0.0.1` only. It attaches only when the attached server's own record names
  `http://127.0.0.1:<port>`, because another account on the machine can listen on an address the attached server does not
  [serviceAttach.ts, `LOOPBACK_HOST`, `probe`]. A server that listens only on `::1` or on one other address is not attached to.
- **Sign-in.** The attached desktop app reuses its saved session after checking that the loopback server belongs
  to the same environment and still accepts it. The main process saves the bearer in `desktop-attach-session`
  in the state directory, with owner-only permissions on macOS and Linux and OS-backed encryption on Windows.
  A missing, expired or revoked session goes through local bootstrap. A server that supplies no desktop bootstrap
  credential uses a five-minute local pairing created by its installed runtime or the bundled command. An already
  spent or expired bootstrap credential is replaced once. A replaced pairing may have been spent by a sign-in
  whose reply was lost, so after the next sign-in succeeds the app revokes the sessions made from the replaced
  pairing that never connected. [apps/desktop/src/banneret/serviceAttach.ts, `signIn`, `revokeLostSessions`]
  [apps/desktop/src/banneret/desktopAttachSessionFile.ts]
- **Never stops it.** For an attached server, the app's start and stop do nothing to it, and the app holds
  no process id for it. Quitting, updating and restarting the app leave it running [serviceAttach.ts, `primary`].
- **Settings.** **Settings → Environments** shows **Using the background service** with its version, or
  **Using a server already running on this computer** for another server
  [apps/web/src/banneret/BackgroundServiceRow.tsx:8-32]
  [apps/web/src/components/settings/ConnectionsSettings.tsx:1857]. The network access, endpoint and Tailscale
  rows give way to the disabled network row. The WSL row stays on Windows, because the app runs the WSL backend
  itself, beside whichever server is local [ConnectionsSettings.tsx:1428-1437]
  [apps/web/src/banneret/attachedServer.ts, `localBackendRows`]. An attached server updates like any other machine
  [attachedServer.ts, `isAttachedPrimary`, `localSwitchInventory`]
  [apps/web/src/components/sidebar/useUpdateEverything.ts:48].

### Saved connections and the macOS keychain

The desktop app keeps the environments a person added, with their sign-in tokens, in
`userdata/connection-catalog.json` [apps/desktop/src/app/DesktopConnectionCatalogStore.ts].

| Platform | Where the catalog is protected                                                                           |
| -------- | -------------------------------------------------------------------------------------------------------- |
| macOS    | not encrypted: a file with mode 0600, replaced atomically; the app does not store it through safeStorage |
| Windows  | safeStorage (data protection, tied to the user's sign-in, not to the app's signature)                    |
| Linux    | safeStorage (the desktop's secret service, tied to the application name, not to a signature)             |

Why macOS differs: macOS builds are ad hoc signed, with no team id, and a keychain item's access list is tied to
the code signature, so each build counted as a new app. After an update, the app opened behind a keychain dialog
and waited for the login password. A file does what the background service already does for its secrets
[apps/desktop/src/banneret/connectionCatalogFile.ts] [apps/desktop/src/main.ts, `layerDesktopFoundation`].

- A file from an earlier build, with `encryptedCatalog` in place of `catalog`, does not decode: the app reads it as
  "no catalog", and the next save replaces it. On macOS the old saved-environment registry is not read either,
  because its tokens are safeStorage-encrypted: only upstream's store, used on other platforms, migrates it
  [apps/desktop/src/banneret/connectionCatalogFile.ts, `layer`]. A person adds other environments again once; the
  local environment signs in by itself [serviceAttach.ts, `withServiceSignIn`].
- A save narrows an older, more open catalog file to 0600 before replacing it, and creates new files as 0600
  [packages/shared/src/atomicWrite.ts, `replacedMode`].
- A missing or damaged file reads as "no catalog", so startup never stops on it.
- The file is written only by a catalog update from the web client [apps/web/src/connection/storage.ts,
  `makeCatalogStore`]: adding, changing, removing or disabling a remote or SSH environment, storing a bearer
  credential or a relay sign-in token, and replacing a corrupt catalog. The local (primary) environment is a platform
  entry held in memory [packages/client-runtime/src/connection/registry.ts, `platformEnvironmentIds`], so a Mac that has
  only the local environment has no connection catalog file. When the app attaches to a service, it stores the
  session in its own file as described above. An app-started server uses the launch bootstrap token
  [packages/shared/src/desktopBootstrapToken.ts].

#### Chromium's key

On macOS Chromium keeps a key in the keychain item "<app name> Safe Storage" and reads it the first time anything is
encrypted. The same ad hoc signing problem applies, and the catalog file does not cover it: the T3 Connect token
store [apps/desktop/src/app/DesktopClerk.ts] encrypts with Electron safeStorage
[@clerk/electron/storage, `resolveCipher`], which reads that item. The app adds the `use-mock-keychain` switch on
macOS before Electron is ready [apps/desktop/src/banneret/chromiumSwitches.ts], hooked in by one line in
[apps/desktop/src/main.ts]. Chromium then uses an in-memory fake keychain whose password is a constant
("mock_password"), so nothing reads the real keychain, and the key is the same on every start.

- **At-rest protection on macOS is file permissions only.** Anything encrypted through Chromium or safeStorage on a
  Mac, including the T3 Connect token file (mode 0600), is readable by anyone who can read the file.
- **Lost once:** values encrypted with the real key by an earlier build no longer decrypt. The T3 Connect store
  returns "no value" for them, so that sign-in is asked for again. Cookies and local storage are not encrypted
  at rest (Electron's cookie encryption fuse is off by default and this repository does not set it), so they are
  not affected.
- **Real keychain reads that remain, on purpose:** the browser import reads another browser's item only when a
  person runs it [apps/desktop/src/preview/BrowserImport/ChromiumKeys.ts, `readKeychainSecret`], and the passkey
  group is set only in a signed build with a provisioning profile.
- **Turning the fuse on later** means choosing the key again: with the mock switch it would protect nothing.

On macOS, the app disables Chromium's `SoftNavigationDetection` feature before Electron is ready. This
prevents an invalid soft navigation timestamp from terminating the renderer during paint
[apps/desktop/src/banneret/chromiumSwitches.ts]. A renderer exit is handled in the desktop window;
the application URL reloads with a bounded retry rate while the service keeps running
[apps/desktop/src/window/DesktopWindow.ts, `render-process-gone`].

On Windows, the app disables Chromium's `CalculateNativeWinOcclusion` feature before Electron is ready, so a
visible window that is not in the foreground is not treated as covered
[apps/desktop/src/banneret/chromiumSwitches.ts].

While attached, the app checks the home every second [apps/desktop/src/banneret/serviceAttach.ts, `poll`]
[apps/desktop/src/banneret/serviceWatch.ts, `WATCH_POLL_MS`]. The state is held in memory only: connected, or
disconnected with the time since every check found the home free and the time before which no offer is made.

| Watch        | Event                                                                                | Next                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connected    | the home is free, or held with no owner record                                       | Disconnected                                                                                                                                         |
| Connected    | another process or port answers                                                      | Connected; the window reloads if the port moved                                                                                                      |
| Disconnected | a server on the home answers                                                         | Connected; closes the dialog below if it is open; a new credential only if the server no longer accepts the app's session; reloads if the port moved |
| Disconnected | the home is held, with no answer                                                     | Disconnected; nothing is offered, and the count of free checks starts again                                                                          |
| Disconnected | the home was free at 9 checks in a row, one a second, and no choice asked it to wait | a dialog with **Start the service**, **Run a server in the app** and **Keep waiting**, one at a time; so 8 to 9 s after the home became free         |
| Disconnected | **Start the service**                                                                | if the home is still free, runs `service start`; offers again after 60 s                                                                             |
| Disconnected | **Run a server in the app**                                                          | if the home is still free, the app relaunches and starts its own server; otherwise it starts nothing                                                 |
| Disconnected | **Keep waiting**                                                                     | offers again after 300 s                                                                                                                             |

The 8 s of checks is longer than the 5 s a service manager waits before it starts a service again (`RestartSec=5`, launchd's
`ThrottleInterval`) plus the time the server takes to hold the home, so a restart shows no dialog. The count starts
when the home is free, not when the server stopped answering: a slow stop does not shorten it. Checks are counted, not timed, so a computer that sleeps and wakes offers nothing early. The window's own
banner ("<machine> is reconnecting") is upstream's and appears about 2 s after the connection drops. The dialog's text
says the same, that the app keeps trying and reconnects by itself, and it closes itself when the server comes
back. On macOS, Electron cannot close a dialog that has no window to belong to; a click after the server returned is
ignored.

[serviceAttach.ts, `carryOut`, `offerChoices`, `poll`] [serviceWatch.ts]

With **Settings → Environments → Local environment** off, the desktop app starts no local server and works as a
client of other environments [apps/desktop/src/settings/DesktopAppSettings.ts:72; docs/user/remote-access.md:95-97].
A background service on the same home can then be added as an environment. With it off, the app does not attach [apps/desktop/src/app/DesktopApp.ts:226-229].

### Background service

Commands [apps/server/src/cli/service.ts:492-502]:

| Command                                     | Does                                                                                                                        | Notes                                                               |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `banneret service install`                  | install and start, or repair                                                                                                | `--allow-downgrade` to replace a newer service [service.ts:237-271] |
| `banneret service stop`                     | stop it; it stays installed                                                                                                 | [apps/server/src/banneret/service/serviceControl.ts:383-394]        |
| `banneret service start`                    | start an installed, stopped service                                                                                         | [serviceControl.ts:394]                                             |
| `banneret service restart`                  | restart; picks up an installed but not running version                                                                      | [service.ts:295]                                                    |
| `banneret service uninstall`                | stop and remove from startup                                                                                                | [service.ts:322]                                                    |
| `banneret service status`                   | status, log path and health problems                                                                                        | [service.ts:349]                                                    |
| `banneret service protect [--undo] [--yes]` | protect the server from agents under memory pressure; Linux with systemd; asks for sudo; can also protect Tailscale and SSH | [service.ts:385-401; background-service.md:47-55]                   |
| `banneret service update`                   | unlisted; repairs and points at `banneret update`                                                                           | [service.ts:272-293]                                                |

**Stop, start and status.** Only the service manager stops the service; nothing finds or kills a process. Each
command reads the state of the machine first and stores nothing, so one that stops half way is run again
[serviceControl.ts:1-3, 305-352].

| System  | `stop`                                                                                      | `start`                                                                       | Counts as stopped                                            |
| ------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Linux   | `systemctl --user stop`                                                                     | clears a failed state, then `systemctl --user start`                          | the unit is inactive; a failed or restarting unit is a fault |
| macOS   | `launchctl bootout`, which keeps the plist                                                  | kicks a loaded agent that is not running; otherwise enables and bootstraps it | the agent is not loaded                                      |
| Windows | writes a `RunOnce` entry, disables the task, ends it and waits up to 120 s for the launcher | enables the task, deletes the entry, runs the task                            | the task is disabled                                         |

[serviceControl.ts:104-225]

| Machine state                    | `stop`                                                                    | `start`                      |
| -------------------------------- | ------------------------------------------------------------------------- | ---------------------------- |
| background service not supported | error                                                                     | error                        |
| not installed                    | says so, exit 0                                                           | error: run `service install` |
| the service serves another home  | refuses, changes nothing                                                  | refuses, changes nothing     |
| run from inside the service      | prints first, then stops; Linux queues the stop, and nothing waits for it | none                         |

[serviceControl.ts:312-338]

- **Printed commands.** A hint names the command a person types, `banneret <command>`, and never the runtime's
  `runtime/versions/<v>/` folder. That holds when the running binary is an installed runtime and a `banneret` is on
  PATH or in the install folder (`~/.local/bin`, or `BANNERET_INSTALL_BIN_DIR`); with neither, upstream's full path
  is kept, because no public command exists. With the install folder's launcher off PATH, every hint, and the one for `sudo`, names that launcher by its path:
  a default Mac shell does not have `~/.local/bin`, and root's PATH cannot find it. Inside the background service
  PATH is the service's, not the terminal's, so a hint there names the launcher by path whenever it exists. `--base-dir` is repeated only for a home a bare command would not use: not
  `~/.banneret`, and not when this process's `BANNERET_HOME` names another home
  [apps/server/src/banneret/service/publicCommand.ts] [apps/server/src/cli/invocation.ts, `resolveHostCliCommand`,
  `resolveHostCliHint`, `resolveRootCliCommand`]. Desktop and web copy that tells a person to run `t3 service`,
  `t3 serve`, `t3 update`, `t3 pair`, `t3 auth`, `t3 triage`, `t3 doctor` or `t3 up` says `banneret` instead, rewritten at
  build time [scripts/banneret/brand.mjs, `COMMAND_COPY_RULES`].
- Both print the same report as `status` afterwards (a `stop` from inside the service does not). `start` waits up
  to 20 s for the service to run [serviceControl.ts:42-43, 339-351].
- **Report.** A stopped service reads `Status: stopped`, with the `start` command. It adds that the service also
  starts at the next login or boot when that is true. A running service adds its process id and port. When another
  server holds the home, the report names that server and does not say the service runs
  [serviceControl.ts:246-303].
- **Windows `RunOnce` rule.** The task repeats every minute, so ending it is not enough, and a disabled task would
  not start at the next sign-in. `stop` therefore first writes the per-user `RunOnce` value
  `BanneretHubServiceStart`, which enables the task at the next sign-in; if that fails, nothing else changes.
  Windows deletes such a value before it runs it, so `status` promises a start at the next sign-in only while the
  value exists. `start`, `service uninstall` and `banneret uninstall` remove it
  [serviceControl.ts:172-224] [apps/server/src/banneret/service/startAtSignIn.ts:1-26]
  [apps/server/src/cloud/bootService.ts:546].

Service problems reported by `status` [bootService.ts:665-701]:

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

### Jobs

A job is a command that keeps running when the server stops: no service restart or stop, update or uninstall
signals it. It runs on Linux with a systemd user manager, on macOS with a desktop login, and on Windows while the
user is signed in. When the machine cannot create a job or the command is not found, `job run` exits non-zero, says
why and starts nothing. [apps/server/src/banneret/jobs/Jobs.ts] [apps/server/src/banneret/jobs/launchdJobs.ts]
[apps/server/src/banneret/jobs/windowsJobs.ts]

| Command                                 | Does                                                                                                                                                       |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `banneret job run <name> -- <command…>` | starts the command in the caller's working folder and environment and prints the name and log path; a name that is already running in this home is refused |
| `banneret job list`                     | this home's jobs, whoever started them: name, `running` or how it ended (`exited <code>`, `exited (SIG…)`, code unknown), start time, log path             |
| `banneret job stop <name>`              | stops a running job or removes an exited one; the log is kept; an unknown name exits non-zero                                                              |

| Item   | Value                                                                                                                                                                                                                        |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name   | 1 to 32 characters from `a-z`, `0-9` and `-`, starting with a letter or a digit                                                                                                                                              |
| Unit   | transient user service `banneret-job-<hash>-<name>.service`; `<hash>` is the first 12 hex characters of the SHA-256 of the state folder                                                                                      |
| Slice  | `app-t3code-agents.slice`, which no server start stops. The agents' memory limit is set on it before each job; if that fails, nothing starts                                                                                 |
| Output | appended to `<home>/jobs/<hash>/<name>.log`                                                                                                                                                                                  |
| Values | the folder, environment and command reach the job in a mode 0600 script that deletes itself once read, so no environment value shows in a process list or the unit's properties                                              |
| Ends   | when its command ends, along with every process it left, so a command that detaches (`tmux new -d`) ends at once. A reboot ends it too, and so do logout without lingering and an out-of-memory kill under the agents' limit |

The table above is Linux's, apart from the name and output rows, which all three systems share. On macOS:

| Item   | Value                                                                                                                                                                                                      |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit   | launchd agent `<service label>.job.<hash>.<name>` in the user's `gui/<uid>` domain, from a plist in `<home>/jobs/<hash>/` (not `LaunchAgents`), with `RunAtLoad`, `AbandonProcessGroup` and no `KeepAlive` |
| Limits | none beyond what agents' processes have. The job takes the caller's open-file limit in place of launchd's 256                                                                                              |
| Values | the same mode 0600 script, so no environment value is in the plist or a process list                                                                                                                       |
| Ends   | when its command ends: it records the exit status and removes itself from launchd. Processes the command left running keep running. Logout and reboot end it                                               |
| Stop   | SIGTERM to the job's process group, SIGKILL after 20 s. A process that left the group (a daemon, `tmux`) is not reached                                                                                    |

On Windows:

| Item   | Value                                                                                                                                                                                      |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Task   | one-run scheduled task `banneret-job-<domain>-<user>-<hash>-<name>` with no trigger and no time limit, not elevated, hosted by a headless console so no window opens                       |
| Limits | none beyond what an agent's own processes have                                                                                                                                             |
| Values | the job folder is readable by the user and SYSTEM only; the environment reaches the job in a file its runner deletes once read, so none shows in the task or a process list                |
| Ends   | when its command ends; processes it left keep running. Signing out or a reboot ends it. `job stop` kills the command's process tree, so a process whose parent had already exited survives |
| Needs  | the user signed in; Windows PowerShell 5.1 able to compile its handle helper (`Add-Type`). Otherwise nothing starts                                                                        |

`banneret service uninstall` and `banneret uninstall` leave jobs running and say how many.

### What a restart would stop

One count says what a restart or update would end. The app and the command line show it before they restart
anything. [apps/server/src/banneret/restartImpact.ts] [apps/server/src/banneret/linkedRestartImpact.ts]
[apps/web/src/banneret/RestartImpact.tsx] [apps/server/src/banneret/restartConfirm.ts]

| Count             | What it is                                                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Replies           | threads with a turn running or waiting                                                                                                 |
| Terminal commands | terminals with a command running                                                                                                       |
| Other processes   | on Linux with agent scopes, their members less each agent's CLI; otherwise, while a provider session is open, what runs below the CLIs |
| Threads           | threads the three counts above belong to                                                                                               |
| Kept jobs         | running `banneret job run` jobs                                                                                                        |

**On the command line**, `banneret service restart`, `banneret service stop` and a `banneret update` that restarts
the service read the count from the service's running server over `GET /api/banneret/restart-impact`, signed in for
two minutes with read access only.

- When something would stop, they say what, for example "This stops 1 agent turn running, 1 other process in 1
  thread.", with the number of jobs that keep running, and ask. The answer defaults to no.
- Without a terminal, `service restart` and `service stop` change nothing and exit non-zero unless `--yes` is
  passed. `update` already restarts nothing without a terminal or `--yes`.
- A server that cannot be read, which includes one older than this read, shows "Count unavailable" with the reason
  on the same line, and is asked about the same way.
- With every count at zero, or no server of the service running, nothing new is asked. A server run by hand is not
  counted, because the service's restart does not stop it.

**In the app:**

- The update dialog (Update everything, an update-track switch and a reinstall) reads each machine that restarts
  over its own connection, without the linked ones, each time it opens, and gives it 3 s. One that does not answer,
  is disconnected or is too old to count shows "Count unavailable".
- Each of those machines gets one line saying what it stops, and the dialog says how many jobs keep running. If
  anything stops or cannot be counted, the confirm button says **Stop work and update** (or **reinstall**). Confirm
  waits while counting, focus starts on Cancel, and only ticked machines count.
- A reinstall of the desktop app with nothing to stop asks the same question as before.
  [apps/web/src/banneret/useReinstallConfirm.tsx]
- The app reads the count with `server.banneretRestartImpact`.

**The count:**

- The caller says `update` or `restart`. An update under the background service swaps the server, so without agent
  scopes it counts no other processes, except on Windows.
- This machine's reply also names up to ten of those threads. No reply carries a command line.
- For a person's session it also asks each linked machine, all at once, over `GET /api/links/restart-impact`.
  A linked machine sends counts only, with no titles, and only while linked environments are on there.
- The count's reads run at the same time and get 2 s, or 7 s when the command line asks, because it waits 10 s.
- A count that fails, and a linked machine that does not answer within 3 s, is unknown, never zero.

### CLI

`banneret` keeps every upstream command [apps/server/src/binCli.ts:72-121]:

| Group                   | Commands                                                                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run and connect         | `banneret [path]`, `start`, `serve`, `app`, `up`, `status`, `pair`                                                                                   |
| Service and updates     | `service`, `update [version]`, `install`, `uninstall`                                                                                                |
| Long jobs               | `job run`, `job list`, `job stop` (Linux, macOS, Windows)                                                                                            |
| Work                    | `thread`, `project`, `workflow`                                                                                                                      |
| Environments and access | `environment`, `auth`, `device`, `theme`, `policy`                                                                                                   |
| Diagnostics             | `doctor`, `browser setup`, `trace summary`, `triage`, `feedback`                                                                                     |
| T3 Connect              | `connect` is unlisted and fails with "T3 Connect commands are unavailable: this build is missing T3 Connect public configuration." [binCli.ts:47-70] |

`banneret pair` prints a pairing link and code. Use it to pair with a seat too.
[docs/banneret/enterprise.md:48-52]

When workspace policy requires device confirmation, the host owner can run `banneret device list` in an
interactive terminal and use the listed ID with
`banneret device confirm <id>`. Enter the six-digit code shown in **Settings → Sharing & access** on that
device, next to the host's name. Running the command again for the same device resumes its open challenge
and reports the time left. On a headless machine with no confirmed device, `banneret device confirm-first`
offers a device picker and uses the same code check. [Confirmation rules](safety.md#banneret-settings)

`banneret project workspace <project> <workspace>` sets a project's workspace through the running Hub; a company
workspace needs `--share-with-company`. [Rules](workspaces-and-enrolment.md#setting-one-projects-workspace-from-a-terminal-or-an-agent)

`banneret thread move <thread> --environment <id> [--project <id>]` moves a thread on a linked
environment with sufficient access. Omitting `--project` moves it to No project.
`banneret orchestrator set <thread> --environment <id> --project <id> [--replace keep]` designates a project
orchestrator there. `banneret orchestrator clear <thread> --environment <id> --project <id>` clears that
project slot when the thread holds it. These commands use the active agent’s MCP endpoint and authorization from
`T3_ACP_MCP_ENDPOINT` and `T3_ACP_MCP_AUTHORIZATION`. The server verifies the active main orchestrator and
applies the destination’s link and workspace rules. Running a command from a shell grants no authority.
[apps/server/src/banneret/linkedOrganizationCli.ts]

`banneret device revoke <id>` revokes the pairing shown by `banneret device list`.
`banneret device revoke --stale` removes unconfirmed pairings inactive for at least seven days and older
unconfirmed localhost desktop attach duplicates. The OS account that owns the Hub data runs either command.
The terminal asks before revoking unless `--yes` is present. If the Hub is running, it checks the live
connections before writing. Without a running Hub, the command takes the server’s ownership lock before
applying the change. The last confirmed device can be revoked after another device is confirmed.
[apps/server/src/banneret/deviceCli.ts] [apps/server/src/banneret/deviceRevocationCliTransport.ts]

The `banneret thread cross-workspace` commands ask to add or remove access. A device recognized as the person must
approve the request in **Settings → Access** on the machine that received it. Requests expire after 24 hours.
`banneret thread cross-workspace list` reads the existing access and lists both link directions. To withdraw
your own pending request, rerun `grant` or `revoke` with `--cancel --receipt-file <path>`, or redirect the receipt
file to stdin with `--cancel`. The CLI saves the receipt under the Hub state directory's private `receipts/`
directory and prints its path. `--receipt-file` accepts a regular file and rejects symbolic links. A successful
withdrawal removes the stored receipt and any receipt file explicitly supplied for that withdrawal. A confirmed
device with an unbound bearer session can withdraw any pending request with
`--cancel --request-id <id> --person-token-stdin`. The CLI itself has no device-confirmation authority.
[apps/server/src/banneret/crossWorkspaceCli.ts]

### Installing the command

1. `install.sh` (or `install.ps1`) downloads the CLI archive from the latest GitHub release of
   `CoreosG/banneret-hub` [scripts/banneret/make-install-scripts.mjs:17-18].
2. It links `banneret` into `~/.local/bin` (or `BANNERET_INSTALL_BIN_DIR`) [apps/server/src/cli/install.ts:72-76].
3. If that folder is not on PATH, and no other `banneret` runs first, an installer run at a terminal asks once
   whether to add it and names what it changes. `install.sh`, `install.ps1` and `banneret install` all ask
   [apps/server/src/banneret/service/pathOffer.ts:132-236] [scripts/banneret/install-path.sh:1-85]
   [scripts/banneret/install-path.ps1:1-52] [scripts/banneret/make-install-scripts.mjs:22-32].

| Shell or system | What a yes changes                                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| zsh             | appends to `~/.zshrc`, or `$ZDOTDIR/.zshrc`                                                                                       |
| bash on Linux   | appends to `~/.bashrc`, or to `~/.profile` when that is the only login file and never loads `~/.bashrc`                           |
| bash on macOS   | appends to `~/.bash_profile`; a new one first loads `~/.bash_login` or `~/.profile`, because bash would otherwise stop reading it |
| fish            | appends to `config.fish` under `XDG_CONFIG_HOME` or `~/.config`                                                                   |
| Windows         | adds the folder to the end of the user PATH, keeping the value's registry type                                                    |

Nothing changes without a yes. The folder goes last, and existing PATH entries keep their order. No answer
within 30 s counts as no. With no one to ask (no terminal, `CI` set, `TERM=dumb`, or PowerShell run with
`-NonInteractive`), the installer prints the command and changes nothing
[pathOffer.ts:18-19, 108-130] [install-path.sh:1-21] [install-path.ps1:8-33]. For a shell the table does not
name, the installer asks nothing.

A command no installer put on PATH, for example one updated in place with `banneret update`, asks the same question
once, at its first run at a terminal. It asks only when no `banneret` is on PATH, the install folder holds a launcher
for this home, and the question was not asked before. An installer or `banneret install` that asked records that in
`runtime/path-offer-asked`, so it is not asked again. It does not ask in the service, in an agent's thread, for
`--json`, `--yes`, `help` or `--version`, or when CI is set or the terminal is dumb. If the marker cannot be written, nothing is asked: it would come back before every command, so
the first failed write logs a warning and the process asks nothing more. Quitting the question cancels the
command that was typed. For bash on Linux with only a `~/.profile` that never loads `~/.bashrc`, a yes writes to
`~/.profile`, the file a login shell reads [apps/server/src/banneret/service/firstRun.ts, `offerPathOnFirstRun`]
[apps/server/src/cli/install.ts, `offerCliInstall`] [install-path.sh].

A `banneret` found earlier on PATH wins; the installer says so [install.ts:153-177]. The desktop app sets up the
command on first launch and offers **Add to PATH** under **Settings → About** [docs/user/install.md:64].

### Desktop app specifics

- Updating the desktop app does not restart a server it is attached to: while attached, the app's stop, for quitting,
  updating and restarting alike, does nothing to that server.
  [apps/desktop/src/banneret/serviceAttach.ts, `primary`; apps/desktop/src/updates/DesktopUpdates.ts:944-963]
- Desktop updates come from GitHub releases (see [updates-and-releases.md](updates-and-releases.md)).
- **Save As:** a download opens the system Save As dialog in the desktop app [docs/banneret/enterprise.md:307-308;
  apps/desktop/src/banneret/downloadSaveDialog.ts].
- Releases are unsigned: Windows needs **More info → Run anyway**; macOS needs
  `xattr -dr com.apple.quarantine "/Applications/Banneret Hub.app"` once [banneret-release.yml:308-309].

### Phones

**Owner decision: no Hub work targets the native phone apps** (`apps/mobile`, `apps/mobile-nitro`). They are
upstream's: people install its store builds, which the fork cannot change. For Banneret Hub, mobile means its web UI
in a phone browser, and layout fixes there stay in scope where they matter.

The stock T3 phone app pairs with the server over LAN or Tailscale by QR or HTTP(S) pairing URL
[docs/banneret/mobile.md:1-3; maintaining.md:98]. CI checks that the stock client pinned at upstream v0.1.13
pairs, opens a company project thread, sends a message and answers a provider request against the built server
[maintaining.md:17; scripts/banneret/mobile/check.sh:3-4]. Fork phone builds can opt in to T3 Connect, push
(`EXPO_PUBLIC_BANNERET_MOBILE_PUSH=1`) and crash reports (`EXPO_PUBLIC_BANNERET_CRASH_REPORTS=1`); releases do not
[mobile.md:7-10].

### Identity checks

| Check                     | Fails when                                                                                                                                                                                                                      | Source                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `check-identity.mjs`      | shipped source names official T3 identity (`~/.t3`, `com.t3tools.*`, `pingdotgg/t3code`, `t3` launcher, `t3code://`, official hosts, "t3 command") beyond `identity-baseline.json`; bundled files are checked after the rewrite | [scripts/banneret/check-identity.mjs:19-37]                  |
| `brand.test.ts`           | a rewrite rule stops matching, or the installer text changed                                                                                                                                                                    | [maintaining.md:12, 15]                                      |
| `identity-bundle.test.ts` | the built server does not show the shipped values                                                                                                                                                                               | [maintaining.md:100-102]                                     |
| Rewrite anchors           | an anchored rule finds no match; the build fails and names the file                                                                                                                                                             | [brand.mjs:120-126; scripts/banneret/egress/brand.mjs:70-82] |

`--update` accepts reviewed hits into the baseline [check-identity.mjs:5].

## Interactions

- The desktop app and the CLI find the running owner through `server-runtime.json` and the lock.
- The attached desktop app reads `/.well-known/t3/environment` on `127.0.0.1` and runs its own `auth pairing create`,
  `auth session list`, `auth session revoke` and `service start` commands
  [apps/desktop/src/banneret/serviceAttach.ts, `probe`, `mintCredential`, `revokeLostSessions`, `carryOut`].
- `banneret update` and the service launcher: see [updates-and-releases.md](updates-and-releases.md).
- Joining a relay is RELAY's [workspaces-and-enrolment.md](workspaces-and-enrolment.md).

## Mechanism and shipped defaults

| Setting or rule                                       | Kind       | Shipped value                                                                  | Where it is set                     | Source                                                |
| ----------------------------------------------------- | ---------- | ------------------------------------------------------------------------------ | ----------------------------------- | ----------------------------------------------------- |
| One server per home                                   | safety     | always on                                                                      | ownership lock                      | [serverOwnership.ts:172-182]                          |
| Home                                                  | default    | `~/.banneret`                                                                  | `BANNERET_HOME`                     | [os-jank.ts:279]                                      |
| Port                                                  | default    | 3793                                                                           | `--port`, `service.env`             | [config.ts:30]                                        |
| Bind address                                          | safety     | localhost                                                                      | `banneret up --lan`, `BANNERET_LAN` | [background-service.md:25]                            |
| Local environment in desktop                          | default    | on                                                                             | Settings → Environments             | [DesktopAppSettings.ts:72]                            |
| Desktop offers the choices after the home was free    | mechanism  | 9 checks in a row, one a second                                                | code                                | [serviceWatch.ts]                                     |
| Desktop home release grace                            | mechanism  | quit timeout + 3 s, polled every 250 ms; not waited for the background service | code                                | [DesktopHomeOwner.ts:63-65; serviceAttach.ts:538-555] |
| Desktop waits for a starting server's owner record    | mechanism  | 3 minutes after the release grace                                              | code                                | [serviceAttach.ts, `OWNER_RECORD_WAIT`]               |
| Desktop attach to the background service              | default    | on, automatic; no setting                                                      | code                                | [serviceAttach.ts, `decide`]                          |
| Desktop connects to `127.0.0.1` only                  | fixed rule | always                                                                         | code                                | [serviceAttach.ts, `LOOPBACK_HOST`]                   |
| The desktop app never stops a server it did not start | safety     | always                                                                         | code                                | [serviceAttach.ts, `primary`]                         |
| PATH change                                           | safety     | only after a yes; folder last; no answer in 30 s is no; asked once per home    | installer, first run                | [pathOffer.ts:1-4, 18-19]                             |
| T3 Connect                                            | fixed rule | off in releases                                                                | build env                           | [banneret-release.yml:104-107]                        |
| Ask before a restart or stop that ends running work   | safety     | always; `--yes` answers it                                                     | code                                | [restartConfirm.ts]                                   |

## Known gaps

- A server that holds the home and writes no owner record within the release grace and 3 minutes more still gets
  upstream's "unavailable" box, and the app quits. The app shows no window while it waits. Opening it again
  attaches. [apps/desktop/src/banneret/serviceAttach.ts, `awaitOwnerRecord`]
- The session left by a lost sign-in reply stays for stale-pairing cleanup when the app quits before it signs in
  again, or when the server refuses the revoke. [apps/desktop/src/banneret/serviceAttach.ts, `revokeLostSessions`]
- While the app is attached, the WSL dialogs keep upstream's wording. **Use only WSL** restarts the app on WSL and
  leaves the server it was attached to running. [apps/web/src/components/settings/ConnectionsSettings.tsx]
- The service tests fake systemd, launchd and Task Scheduler, no test shows macOS's Login Items list, and no test
  runs the packaged desktop app. The question `install.ps1` asks is tested only on Windows, which no automatic CI
  job runs [apps/server/src/banneret/service/installPrompt.windows.test.ts].
  → [PRD-MACH-service-stop-start-and-path](../prd/PRD-MACH-service-stop-start-and-path.md),
  [PRD-MACH-desktop-attaches-to-service](../prd/PRD-MACH-desktop-attaches-to-service.md)
- Background processes that agents start from a thread (`tmux`, `nohup`, shells left running) end or survive by how
  the server stops. A unit restart ends them on macOS and on Linux without agent scopes; with scopes the next server
  start stops them. A launcher swap (an update handoff, a crash restart) leaves processes outside the server's tree
  running on macOS and on Linux without scopes.
  Terminal-pane jobs started with `tmux` or `nohup` survive on Linux. A command started with `banneret job run`
  survives. No test runs a Windows job against a real Task Scheduler.
- `banneret up`, `banneret service install` and `banneret service uninstall` can restart or stop the service
  without showing the count. No test runs a restart or stop of a real service through the question.
- The count of other processes includes servers an idle agent session keeps running, such as MCP servers. Without
  agent scopes it names no thread for them, and knows only the Codex, Claude, Cursor, OpenCode, Grok and
  Antigravity CLIs by name, so it misses what other providers' agents start. No test reads a real agent scope.
  → [PRD-MACH-restart-keeps-background-jobs](../prd/PRD-MACH-restart-keeps-background-jobs.md)
- The public user docs (`docs/user/*.md`) are upstream text: they say `t3`, `~/.t3`, `t3code-<domain>-<user>`,
  telemetry on and T3 Connect recommended.

## Decisions

- [MACH-02 Keep upstream's commands and discovery paths, rename identity at build time](../decisions/MACH-02-identity-rewrite-at-build-time.md)
