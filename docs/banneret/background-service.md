# The background service and the `banneret` command

Banneret Hub can run as a background service for your user, so agents keep working when no window
is open. Install it with `banneret service install`.

## Stop and start

| Command                      | What it does                                                                       |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| `banneret service stop`      | Stops the service. It stays installed and starts again at your next login or boot. |
| `banneret service start`     | Starts an installed, stopped service. It keeps its port.                           |
| `banneret service status`    | Shows whether it runs or is stopped, its process id and port, and any problem.     |
| `banneret service uninstall` | Stops the service and removes it from startup.                                     |

`stop` and `start` can be run twice. Run from a thread inside the service, `stop` ends that
thread's session; start the service again from a terminal.

When agents or terminals are working, `stop`, `restart` and an `update` that restarts the service
say how much would end and ask first. In a script or from a thread, add `--yes` to go ahead;
without it `stop` and `restart` change nothing.

On Windows, `stop` turns the scheduled task off, because the task would otherwise start the
service again within a minute. It also adds a one-time entry under your user's `RunOnce` key that
turns the task on again at your next sign-in. Windows removes that entry before it runs it. When
the entry is gone, `status` no longer says the service starts by itself: run
`banneret service start`. Uninstalling the service removes the entry.

Only one server can use a home. If you start the service while another server uses it, the
service waits and takes over when that server stops.

## The desktop app and the service

When the background service uses the same home as the desktop app, the app connects to it. It
does not start a server of its own, and it never stops the service: quitting or updating the app
leaves it running. **Settings > Environments** shows **Using the background service** with the
service's version. The service updates like any other machine.

If another server holds the home, such as `banneret serve`, the app says so and offers
**Connect to it**.

If the server stops while the app is connected to it, the app shows it as disconnected. Once the
home has stayed free for 8 seconds, so a restart does not count, it offers:

| Choice                  | What happens                                                                                        |
| ----------------------- | --------------------------------------------------------------------------------------------------- |
| Start the service       | Runs `banneret service start`.                                                                      |
| Run a server in the app | Restarts the app, which then runs its own server. It does nothing if a server holds the home again. |
| Keep waiting            | Asks again in about five minutes.                                                                   |

The window's own notice says Banneret Hub is reconnecting, and the box says the same. The box
closes by itself when the server comes back, except on macOS when it has no window to belong to.

The app reconnects by itself if the server comes back. It signs in with a one-time credential
written into your home folder, which other users of the computer cannot read. If the server
rejects that sign-in, the app makes one new credential and tries again.

The app connects only to `127.0.0.1`. It does not connect to a server that listens only on another
address, for example one started with `--host ::1` or with a single network address.

A WSL-only desktop app does not use this home, so it does not connect to a service.

## Saved connections on a Mac

Banneret Hub builds for macOS are not signed with an Apple developer account, so the macOS keychain
treats every new build as a different app. Two things would ask for your keychain password after an
update, and the app avoids both:

- **Saved connections.** The other environments you added, with their sign-in tokens, are kept in
  `connection-catalog.json` in your home's `userdata` folder, readable by your user only. The file is
  not encrypted by Chromium or Electron: the `0600` mode is its only protection. It appears when you
  first add one; with only this computer's own environment it does not exist.
- **Chromium's own key.** On macOS the app starts Chromium with its mock keychain. Anything the app
  encrypts through Chromium or Electron (today the T3 Connect sign-in) uses a fixed key built into
  Chromium, not a secret in your keychain, so it protects nothing beyond the file's `0600` mode.

The app never asks for your keychain password, after an update or at any other time.

What is lost once, on the first start of the version that has the switch: a T3 Connect sign-in saved
by an earlier build cannot be read any more, so sign in to T3 Connect again. A catalog written by an
earlier build, which used the keychain, is not read either: add your other environments again. The
local environment needs nothing: the app signs in to it by itself on every start.

Windows and Linux keep the system's own protection (Windows data protection, or the desktop's secret
service). Neither depends on how the app is signed, so an update does not ask for anything.

## Putting `banneret` on PATH

The installer links the command into `~/.local/bin`. If that folder is not on your PATH, an
installer run at a terminal asks once whether to add it, and names what it will change:

| Shell         | File                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| zsh           | `~/.zshrc` (or `$ZDOTDIR/.zshrc`)                                                                                               |
| bash on Linux | `~/.bashrc`. With only a `~/.profile` that never loads `~/.bashrc`: `~/.profile`, which a login shell reads.                    |
| bash on macOS | `~/.bash_profile`. If you do not have one, the new file also loads your `~/.profile` or `~/.bash_login`, so those keep working. |
| fish          | `~/.config/fish/config.fish`                                                                                                    |
| Windows       | your user PATH                                                                                                                  |

Nothing changes unless you answer yes, and no answer within 30 seconds counts as no. The folder
goes last, and your other PATH entries keep their order. Without a terminal, the installer only
prints the command that would add it.

A `banneret` command that was updated with `banneret update`, not installed again, asks the same
question once, the first time you run it at a terminal while no `banneret` is on your PATH. It
does not ask again after an installer or an earlier run asked, whatever you answered. If you quit
the question, the command you typed does not run. Commands that print hints name `banneret`, and
repeat `--base-dir` only when your home is not `~/.banneret`.

## The macOS background item

macOS lists the background service under Login Items as **Banneret Hub**. The launch agent starts
the script `~/.banneret/runtime/Banneret Hub`, which becomes the server's runtime in the same
process. `banneret service install` writes both. A service installed before this change keeps the name `t3`,
and `banneret service status` calls it not current, until `banneret service install` or `banneret
update` writes its launch agent again. An update from the app's update dialog only repoints the
version, so it does not.
