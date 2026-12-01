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

If the server stops while the app is connected to it, the app shows it as disconnected and, after
a short wait, offers:

| Choice                  | What happens                                                                                        |
| ----------------------- | --------------------------------------------------------------------------------------------------- |
| Start the service       | Runs `banneret service start`.                                                                      |
| Run a server in the app | Restarts the app, which then runs its own server. It does nothing if a server holds the home again. |
| Keep waiting            | Asks again in about five minutes.                                                                   |

The app reconnects by itself if the server comes back. It signs in with a one-time credential
written into your home folder, which other users of the computer cannot read. If the server
rejects that sign-in, the app makes one new credential and tries again.

The app connects only to `127.0.0.1`. It does not connect to a server that listens only on another
address, for example one started with `--host ::1` or with a single network address.

A WSL-only desktop app does not use this home, so it does not connect to a service.

## Putting `banneret` on PATH

The installer links the command into `~/.local/bin`. If that folder is not on your PATH, an
installer run at a terminal asks once whether to add it, and names what it will change:

| Shell         | File                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| zsh           | `~/.zshrc` (or `$ZDOTDIR/.zshrc`)                                                                                               |
| bash on Linux | `~/.bashrc`                                                                                                                     |
| bash on macOS | `~/.bash_profile`. If you do not have one, the new file also loads your `~/.profile` or `~/.bash_login`, so those keep working. |
| fish          | `~/.config/fish/config.fish`                                                                                                    |
| Windows       | your user PATH                                                                                                                  |

Nothing changes unless you answer yes, and no answer within 30 seconds counts as no. The folder
goes last, and your other PATH entries keep their order. Without a terminal, the installer only
prints the command that would add it.
