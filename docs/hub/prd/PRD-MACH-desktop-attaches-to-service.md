# PRD-MACH-desktop-attaches-to-service: the desktop app uses a running background service

## Status

Pending approval. Partly built.

## Current behaviour

- At start the desktop app checks the home's ownership lock. If a server holds it after the grace period (quit
  timeout + 3 s), the app shows "This T3 home is unavailable" and quits [apps/desktop/src/app/DesktopApp.ts:238-253;
  apps/desktop/src/backend/DesktopHomeOwner.ts:63-79].
- A manual path exists: turn off **Settings → Environments → Local environment**, then add the service's address as
  an environment [apps/desktop/src/settings/DesktopAppSettings.ts:72; docs/user/remote-access.md:95-97]. Nothing
  offers this, and the setting is only reachable once the app runs.
- The error text tells people to stop the service with `banneret service uninstall` before using the desktop app
  [DesktopHomeOwner.ts:108-120].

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

## Open points

- R3: reuse T3's existing local pairing (a bootstrap token read from the home) or a new loopback-only grant.
  Agent decision, pending approval: reuse the existing local pairing.

## Folds into

[map/desktop-service-cli.md](../map/desktop-service-cli.md), sections Ownership lock and Background service.

## Sources

DesktopApp.ts:220-260; DesktopHomeOwner.ts; DesktopAppSettings.ts:72; serverOwnership.ts; remote-access.md:95-97.
