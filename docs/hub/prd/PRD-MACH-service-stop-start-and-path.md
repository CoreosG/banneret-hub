# PRD-MACH-service-stop-start-and-path: stop and start the service; put `banneret` on PATH

## Status

Approved PRD · 2026-12-01. Partly built.

## Current behaviour

- `banneret service` has `install`, `restart`, `uninstall`, `status`, `protect` and an unlisted `update`. There is
  no `stop` or `start` [apps/server/src/cli/service.ts:491-500]. Stopping today means `uninstall`, which also
  removes the service from startup.
- `install.sh` and `banneret install` link the command into `~/.local/bin`. When that folder is not on PATH they
  print a command that appends it to the shell profile, but never run it [scripts/install.sh:362-397;
  apps/server/src/cli/install.ts:178-221].
- On macOS with bash, and on Windows for new windows, no ready command is printed [install.sh:376;
  install.ts:181-185].
- The desktop app sets up the command on first launch and offers **Add to PATH** under **Settings → About →
  banneret command** [docs/user/install.md:64]. People who install only the CLI or service do not see it.

## Requirements

- **R1 (mechanism).** `banneret service stop` stops the running service and leaves it installed and enabled at
  login or boot:
  - Linux: `systemctl --user stop banneret-hub.service`;
  - macOS: `launchctl bootout` of `com.coreosg.banneret-hub.service`, keeping the plist;
  - Windows: end the `banneret-hub-<domain>-<user>` task, keeping it registered.
- **R2 (mechanism).** `banneret service start` starts an installed, stopped service (`systemctl --user start`,
  `launchctl bootstrap`, run the task). On a machine with no service it says to run `banneret service install`.
- **R3 (mechanism).** `stop` and `start` are idempotent and print the resulting state, as `status` does.
- **R4 (mechanism).** `banneret service status` reports a stopped-but-installed service as stopped, not as a fault.
- **R5 (mechanism).** When the bin folder is not on PATH, an interactive install asks once whether to add it, names
  the file it will change, and on yes appends the line. It covers zsh, bash (also on macOS, via
  `~/.bash_profile`), fish and the Windows user PATH. A non-interactive install only prints the line.
- **R6 (safety).** The installer never edits a shell profile without a yes, and never reorders existing PATH
  entries. The added folder goes last.

## Acceptance criteria

1. On each OS, `banneret service stop` then `banneret service status` shows stopped; a reboot or new login starts
   the service again.
2. `banneret service start` after stop shows running, on the same port.
3. Running `stop` twice exits 0 both times.
4. On a Mac with zsh and `~/.local/bin` missing from PATH, answering yes makes `banneret` work in a new Terminal
   window.
5. Answering no, or piping the installer without a terminal, leaves every profile file unchanged and prints the
   line.

## Mechanism vs default

All mechanism. R6 is a safety limit.

## Out of scope

- Desktop attach to the service (PRD-MACH-desktop-attaches-to-service).
- Changes to upstream's service files.

## Open points

None.

## Folds into

[map/desktop-service-cli.md](../map/desktop-service-cli.md), sections Background service and Installing the command.

## Sources

service.ts:236-500; bootService.ts:61-65, 296-440; install.sh:362-397; install.ts:145-221.
