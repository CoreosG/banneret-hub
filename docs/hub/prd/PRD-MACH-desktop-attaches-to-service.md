# PRD-MACH-desktop-attaches-to-service: the desktop app uses a running background service

## Status

Approved PRD · 2026-12-01. Partly built.

## Current behaviour

- R1 to R7 are in the code ([map/desktop-service-cli.md](../map/desktop-service-cli.md), "The desktop app and a
  held home").
- An app that starts while the service is starting waits for it, up to 3 minutes after the release grace. If the
  service takes the home while the app's own server is starting, the app relaunches and attaches.
- While attached, the WSL settings row stays on Windows. A session left by a lost sign-in reply is revoked after
  the next sign-in.
- Not shown yet: no test runs the packaged desktop app, so criterion 5 (a second OS user) and criterion 6 (macOS,
  Windows and Linux) are not shown. The map's known gaps list the cases where the app still quits.

## Requirements

- **R1 (mechanism).** When the home is owned by a live background service (`serviceManaged: true` in
  `server-runtime.json`), the desktop app does not start its own server. It connects to that service as its local
  environment, on loopback, and opens normally.
- **R2 (safety).** The one-server-per-home rule stays. The desktop app never starts a second server on an owned
  home and never stops the service by itself.
- **R3 (mechanism).** The connection uses a credential the service issues to a local client without a pairing
  code typed by hand. Only a process of the same OS user can obtain it.
- **R4 (mechanism).** When the server that owns the home is not a background service (a foreground `banneret serve`, or a server
  started over SSH), today's message stays, with a third choice: **Connect to it** when it answers on loopback.
- **R5 (mechanism).** While attached, the desktop app shows "Using the background service" in Settings →
  Environments, with the service's version. App updates do not restart the service; the service updates through
  the update dialog like any machine.
- **R6 (mechanism).** When the service stops while the app is attached, the app shows the environment as
  disconnected and offers **Start the service** (see PRD-MACH-service-stop-start-and-path) or **Run a server in the
  app**.
- **R7 (default).** Attaching is automatic; no setting is needed.

## Acceptance criteria

1. With the service running on `~/.banneret`, opening the desktop app shows threads and projects from the service,
   with no error box.
2. `banneret service status` before and after shows the same service process id.
3. With a foreground server on the home, the app offers **Connect to it**, and choosing it opens the app.
4. Stopping the service while attached shows the disconnected state with the two choices.
5. A second OS user on the same machine cannot attach to the first user's service.
6. The same holds on macOS, Windows and Linux.

## Mechanism vs default

All mechanism. R7 is the shipped default.

## Out of scope

- Sharing one service between several OS users (POOL seats use separate homes).
- Changing upstream's ownership lock.

## Settled points

- R3: the credential comes from T3's existing local pairing (a bootstrap token read from the home), not from a new
  loopback-only grant.

## Open points

None.

## Folds into

[map/desktop-service-cli.md](../map/desktop-service-cli.md), sections Ownership lock and Background service.

## Sources

DesktopApp.ts:220-260; DesktopHomeOwner.ts; DesktopAppSettings.ts:72; serverOwnership.ts; remote-access.md:95-97.
