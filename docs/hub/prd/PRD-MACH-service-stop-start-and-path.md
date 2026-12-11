# PRD-MACH-service-stop-start-and-path: stop and start the service; put `banneret` on PATH

## Status

Approved PRD · 2026-12-01. Partly built.

## Current behaviour

- R1 to R6 are in the code: `service stop`, `service start`, the stopped report and the PATH question
  ([map/desktop-service-cli.md](../map/desktop-service-cli.md), "Background service" and "Installing the command").
- Run by hand on Windows 11 against the real Task Scheduler (2026-12-11, release 0.1.1502, scratch task name):
  install, stop, start and uninstall worked. A stopped service stayed stopped past the task's one-minute repeat;
  running the sign-in entry brought it back within a minute; `start` came back on the same port; `stop` twice
  exited 0; uninstall removed the task and the entry.
- The question `install.ps1` asks is tested on Windows PowerShell 5.1 and PowerShell 7, only on Windows
  [apps/server/src/banneret/service/installPrompt.windows.test.ts].
- Not shown yet: the automated service tests fake the service managers
  [apps/server/src/banneret/service/serviceControl.test.ts:34], no run covered a real reboot or new sign-in, and
  nothing runs criterion 1 on Linux or macOS, or criterion 4 on a Mac. Citations in this section are at fork
  `3435387e59`.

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
