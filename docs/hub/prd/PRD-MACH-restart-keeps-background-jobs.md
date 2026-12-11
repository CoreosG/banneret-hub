# PRD-MACH-restart-keeps-background-jobs: a service restart keeps (or warns about) agents' background jobs

## Status

Approved PRD · 2026-12-02. Built: R1 to R7. Not yet run on real machines: criteria 1, 2 and 6, and criteria 9 to
11 against a real service.

## Current behaviour

- R1 to R4 on Linux, macOS and Windows, and R7, are in the code
  ([map/desktop-service-cli.md](../map/desktop-service-cli.md), "Jobs").
- R5's counts are in the code as one server read, `server.banneretRestartImpact`, which also asks linked machines
  ([map/desktop-service-cli.md](../map/desktop-service-cli.md), "What a restart would stop").
- R6 is in the app: Update everything, an update-track switch and the desktop reinstall show each restarting
  machine's counts and default to cancel (criteria 15 to 17), covered by unit tests of the logic only.
- R6 is on the command line: `service restart`, `service stop` and an `update` that restarts the service show the
  counts and default to no (criteria 9 to 12). Tests cover the question and the read from a server's real route; none
  restarts a real service [apps/server/src/banneret/restartConfirm.test.ts].
- No test runs criterion 1 or 2 through a restart of a real service. A test stops an agent slice beside a running
  job instead [apps/server/src/banneret/jobs/Jobs.test.ts].
- Criterion 5 was run once by hand on macOS 26.6 with a stand-in launchd agent in place of the service: after its
  `launchctl bootout` the job kept its process id and the stand-in's plain background child was gone. No test
  repeats it, and none runs a launcher swap on macOS.
- Criterion 6 has not been run on a real machine. The Windows tests fake Task Scheduler; one runs the job's
  PowerShell runner for real [apps/server/src/banneret/jobs/windowsJobs.test.ts].

The rest of this section describes what a restart does to processes that were not started as jobs.

A person who starts a long job from a Hub thread (a build, a test loop, a watcher) can lose it when the server
stops. What ends depends on how the server stops and on the system. Citations in this section are at fork
`73430f9d41`.

There are two ways a service-hosted server stops:

- **Unit restart.** The service unit, job or task itself stops or restarts: `banneret service restart`,
  `banneret service stop`, `banneret update` with a service restart, uninstall, or the supervisor restarting a
  launcher that died [bootService.ts:127-135].
- **Launcher swap.** The launcher stays up and replaces its server child, so the unit never restarts. An update
  handoff does it: the server asks the launcher to activate the prepared version
  [apps/server/src/cloud/selfUpdate.ts:266], and the launcher terminates the child and starts the new one
  [apps/server/src/serviceLauncher.ts:1368-1370]. The sidebar's Update everything and a remote update take this
  path on every machine whose server runs under the service [selfUpdate.ts:266;
  apps/web/src/components/sidebar/updateEverything.logic.ts:42-51]. A crash restart takes it too: the launcher
  starts a new active child when the old one exits [serviceLauncher.ts:1460, 1490-1494]. The launcher signals only
  the server child's own process, and never stops its cgroup or process group
  [serviceLauncher.ts:787-800]. On Windows it asks the child to stop over IPC [serviceLauncher.ts:950].

**Linux, with agent scopes on** (a systemd user manager, `XDG_RUNTIME_DIR`, `systemd-run` and `systemctl` are
found, and a probe scope starts; scopes are Linux only [apps/server/src/process/agentScope.ts:103, 167-189]).
Both paths behave the same:

- An agent's CLI and every process it starts (`tmux`, `nohup`, `setsid` daemons) run in a transient scope
  `t3code-<name>-<id>.scope` under a slice owned by this home
  [agentScope.ts:431-470]. The scope is not in the service's cgroup, so stopping the service unit does not signal
  it. The unit is `KillMode=mixed` with `OOMPolicy=continue`
  [apps/server/src/cloud/bootService.ts:127-131].
- Those processes still die:
  - When the agent's session ends, the adapter stops its scope, which reaps every process in it, including
    `setsid` descendants [agentScope.ts:364-390; apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts:1803-1819;
    packages/shared/src/AgentScope.ts:20-24].
  - When a server starts, which a launcher swap does as well, it stops the whole slice of the previous server, so
    that two copies of one session never work in the same worktree. It skips this when another live server owns
    the same state folder [agentScope.ts:134-163, 172].
  - When a server starts, it SIGKILLs every agent CLI that a dead server recorded
    [apps/server/src/process/providerProcesses.ts:90-125].
- A job started from an agent's shell is therefore a child of the thing that is killed. The `systemd-run --user`
  command that an agent runs itself does create a unit outside that slice, and nothing in the Hub stops it.
  Nothing in the Hub tells agents to use it.
- **Terminals** (the terminal pane) already outlive a restart in part. Their shell runs in a second, shared slice
  that no start ever stops [agentScope.ts:455; apps/server/src/terminal/Manager.ts:2943-2949;
  packages/shared/src/AgentScope.ts:11-12]. At server stop the manager sends each shell SIGHUP, then SIGTERM, so
  `tmux` and `nohup` jobs survive and plain `&` jobs do not [Manager.ts:2319-2327, 3406-3425]. One provider's
  service process (OpenCode) is already started the same way [packages/provider-opencode/src/server/v2/OpenCode2Service.ts:70-75].

**Linux, with agent scopes off.** Scopes are off whenever the service's user has no working systemd user
manager: no `XDG_RUNTIME_DIR`, no `systemd-run` or `systemctl`, or a failed probe
[agentScope.ts:167-171, 186-189].
The agents' own `systemd-run --user` needs the same manager, so it fails there too. Commands run without a scope
[agentScope.ts:443], so they are children of the server inside the service's own cgroup.

- **Unit restart:** systemd kills what is left in the cgroup, so every process ends, including `tmux` and `nohup`
  daemons that left the server's process tree [bootService.ts:127-131].
- **Launcher swap:** nothing signals the cgroup, so a process that has left the server's process tree (`tmux`,
  `nohup`, `setsid`) keeps running. The agent CLIs that the dead server recorded are SIGKILLed when the next
  server starts [providerProcesses.ts:90-125]; processes those CLIs started are not recorded. No test shows which
  of an agent's other processes survive.

**macOS:** the service is one launchd job with no scopes [agentScope.ts:103]. The plist sets no
`AbandonProcessGroup`, so launchd's default (false) applies. It ends the job's remaining processes when the launcher
exits, and keeps them across a child swap [bootService.ts:159-210; comment at 163-166].

- **Unit restart:** the launcher exits, so launchd ends the job's remaining processes. Whether a daemonized job
  (`tmux`) leaves that process group has no test.
- **Launcher swap:** the launcher does not exit, so agents' processes survive the swap [bootService.ts:165].

**Windows:** the service is one scheduled task, `IgnoreNew`, with no time limit [bootService.ts:218-263]. Whether
ending the task ends the processes it started has no test. The launcher's swap stops only the child, over IPC
[serviceLauncher.ts:787-800, 950]; whether the processes the child started survive has no test either. The
server's own process-tree kill uses `taskkill /T /F`
[packages/provider-acp/src/server/AcpSessionRuntime.ts:1045-1062]. No scopes exist.

**What a person was told** before R6: `banneret update` said that a restart "interrupts anything running in it: agent turns,
terminals, remote clients", and asked once [apps/server/src/cli/update.ts:478-490]. It named no count.
`banneret service restart` asked nothing [apps/server/src/cli/service.ts:295-312]. The sidebar's Update everything and
the desktop app's reinstall restarted every server they host without naming what is running
[apps/web/src/components/sidebar/updateEverything.logic.ts:42-51, 271-274].

## Requirements

- **R1 (mechanism).** `banneret job run <name> -- <command…>` starts the command as its own job, which a unit
  restart, a launcher swap, a service stop, an update, an uninstall or a later start never signals. It keeps the
  caller's working folder and environment, appends output to the job's log, and prints the name. A name already
  running in this home is refused. Per system:
  - Linux: a transient user service `banneret-job-<hash>-<name>.service` started with `systemd-run --user --collect`,
    in the shared agents slice that terminals use, so the agents' memory and CPU limits apply to it (R4);
  - macOS: a launchd job `<service label>.job.<hash>.<name>` bootstrapped from a plist kept under
    `~/.banneret/jobs/<hash>/`, with `RunAtLoad`, no `KeepAlive` and `AbandonProcessGroup` true;
  - Windows: a one-run scheduled task `banneret-job-<domain>-<user>-<hash>-<name>` with no time limit, started at
    once.

  Names and homes:
  - A name is 1 to 32 characters from `a-z`, `0-9` and `-`, and starts with a letter or a digit. Anything else is
    refused with the rule, so a name is safe in a unit name, a label, a task name and a path.
  - `<hash>` is the first 12 hex characters of the SHA-256 of this home's state folder, the way the home's agent
    slice is named [agentScope.ts:31-34]. Two homes on one machine can use the same job name without meeting.
  - The log is `~/.banneret/jobs/<hash>/<name>.log`.

  When the machine cannot create a job, `job run` creates nothing, starts no plain background process, exits
  non-zero and says why. On Linux that is a machine with no working systemd user manager (the same test as agent
  scopes: no `XDG_RUNTIME_DIR`, no `systemd-run`, or `systemd-run --user` failing to start a unit), and the message
  says so. It never falls back to a child of the server, which a restart would end without notice.

- **R2 (mechanism).** `banneret job list` shows each job's name, state (running, or exited with its code), start
  time and log path, for this home only. `banneret job stop <name>` stops a running job of this home, or forgets an
  exited one, and removes its unit, plist or task. Jobs are listed whoever started them, a person or an agent.
- **R3 (mechanism).** The Hub never signals a job it did not stop on request. `banneret service uninstall` and
  `banneret uninstall` leave jobs running and print how many.
- **R4 (safety).** On Linux a job runs inside the agents' slice limits. Those memory limits are set at runtime
  only, and only when an agent scope starts [agentScope.ts:197, 225, 444], so `job run` applies them to the slice
  before it starts the job. On macOS and Windows nothing limits a job beyond what an agent's own processes have
  there, and the page for each says so.
- **R5 (safety).** Before a restart that would end running work, the Hub counts what that restart would end and says
  so. The counts are agent turns running, terminals with a running command, and other processes started by agents,
  with the number of threads they belong to. Agent turns and terminal commands are counted the same on every path,
  because the server stops them whichever way it stops. "Other processes" depends on the path:

  | System            | Unit restart                                                                  | Launcher swap                                                                                   |
  | ----------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
  | Linux, scopes on  | members of the agent scopes (the next start stops the slice)                  | the same                                                                                        |
  | Linux, scopes off | descendants of the server process, leaving out agent CLIs and terminal shells | none: a process that left the server's tree survives                                            |
  | macOS             | descendants of the server process, same leaving-out                           | none: agents' processes survive a swap                                                          |
  | Windows           | descendants of the server process, same leaving-out                           | descendants of the server process, same leaving-out (survival is untested, so they are counted) |

  The descendants are found with one process-tree read per restart, the same walk on Linux with scopes off, macOS
  and Windows. A job from R1 is never counted, and the warning says how many jobs keep running.

- **R6 (safety).** These restarts show R5's counts first, for the path each takes:
  - `banneret service restart`, `banneret service stop` and `banneret update` with a service restart (unit
    restart);
  - the sidebar's Update everything, for every machine it is about to update (launcher swap on a machine whose
    server runs under the service);
  - the desktop app's reinstall, for every backend it hosts.

  A person can cancel with nothing changed. When the count is above zero the confirmation defaults to no. Without a
  terminal, `service restart` and `service stop` need `--yes`; without it they print the counts, change nothing and
  exit non-zero. With a count of zero nothing new is asked.

  Each server counts its own processes. The sidebar and the desktop app read a machine's counts from that machine's
  own server over the connection they already hold to it, when the confirmation opens, not from a cached value.
  A machine that cannot be read shows "count unavailable" and counts as above zero.

- **R7 (mechanism).** `docs/banneret/agent-rules.md` tells agents that a job that must survive a restart runs as
  its own job, and that background processes started from a thread end when the service restarts. The Hub's
  document skill points to that page and holds no copy.

## Acceptance criteria

1. On Linux with a user manager, `banneret job run build -- sleep 600` then `banneret service restart --yes` leaves
   the `sleep` running with the same process id, and `banneret job list` shows it running. The same holds after a
   launcher swap, started by killing the server child's own process.
2. On a Linux machine with a user manager, an unwrapped `sleep 600 &` started from an agent's shell does not
   survive `banneret service restart --yes`; the job from criterion 1 does.
3. On Linux with no systemd user manager, `banneret job run build -- sleep 600` exits non-zero, prints that no user
   manager is available, and creates no unit and no process. A name with a space, an upper-case letter or a slash
   is refused on every system.
4. On Linux, the job unit's `Slice` is the shared agents slice, and that slice's `MemoryMax` is set (not
   `infinity`) right after `job run` on a machine where no agent has started since the user manager started.
   Checked with `systemctl --user show` on the unit and on the slice.
5. On macOS, `banneret job run` then `launchctl bootout` of the service leaves the job running, and `job list` shows
   it. The same job, started as a plain child of an agent's shell, is gone after the service restart. The job also
   survives a launcher swap.
6. On Windows, `banneret job run` then ending the service's task leaves the job's process running, and `job list`
   shows it. The job also survives a launcher swap.
7. `banneret job stop <name>` ends a running job and leaves no unit, plist or task. Stopping a name that does not
   exist exits non-zero.
8. Two homes on one machine each run a job named `build`: both start, each home's `job list` shows only its own,
   and `job stop build` in one leaves the other running.
9. With one agent turn running and one process an agent backgrounded, `banneret service restart` prints "1 agent
   turn running, 1 other process in 1 thread" and asks, defaulting to no. Answering no changes nothing.
10. With a count of zero, `banneret service restart` behaves as before. With a count above zero and no terminal, it
    exits non-zero without restarting, and with `--yes` it restarts.
11. `banneret update` that restarts the service shows the same counts in its existing confirmation.
12. A job started by `banneret job run` is not in the count, and the warning says how many jobs keep running.
13. On macOS and on Linux with scopes off, a launcher swap warning counts no "other processes", and a unit restart
    warning counts the processes that restart ends.
14. Uninstalling the service leaves a running job, and the command says how many are still running.
15. With one agent turn running on a machine, the sidebar's Update everything shows that machine's counts before it
    starts, and the confirmation defaults to no. Cancelling starts no update and changes nothing on any machine.
16. The same for the desktop app's reinstall: it shows the counts of every backend it hosts, defaults to no, and
    cancelling changes nothing.
17. For a remote machine, the counts shown are the ones that machine's own server reports when the confirmation
    opens. With that machine's connection down, it shows "count unavailable", the confirmation defaults to no, and
    the machine is not updated unless the person confirms.

## Mechanism vs default

All mechanism, except R4 to R6, which are safety limits: on by default, with no policy value in them. The Hub does not decide
which jobs are long or which should survive; a person or an agent chooses by starting a job with R1. No setting
makes a restart end jobs.

## Out of scope

- Keeping an agent's own session or its CLI alive across a restart. A restarted server resumes the session, and two
  copies of one session must not work in one worktree (current behaviour).
- Re-attaching an agent's shell to a surviving job. The agent reads the log and `job list`.
- A company's own skills, rules and boards that tell its agents when to use a job.
- Moving the terminal pane's shell, which already outlives a restart, into R1's mechanism.
- Cancelling or rolling back a restart after its confirmation.

## Open points (agent decisions)

- **No job without its memory limit.** When the slice's memory limit cannot be set, or the user manager has no
  memory controller to enforce it, `job run` starts nothing. Basis: R4 is a safety limit.
- **Command, not a setting.** Agent shells are children of a provider's CLI, which the Hub does not start and cannot
  tell a long job from a short one. A per-job command is the one mechanism that works on all three systems.
  Basis: the issue's "mechanism only, no policy".
- **Windows through a scheduled task.** A task is independent of the service's task, so ending one does not end the
  other. Whether `/End` of the service's task leaves it untouched needs a run on a real Windows machine; criterion 6
  is that run.
- Agent decision, pending review: a Windows job runs only while its user is signed in, never elevated, so no
  password is stored.
- Agent decision, pending review: `job stop` on Windows kills the command's process tree; a process that left the
  tree survives, and so do processes left behind when the command ends (no Windows job object).
- **macOS plist kept out of `LaunchAgents`.** The job runs until it ends or the person signs out, and does not start
  at the next login. Basis: a restart-surviving job is not a login item.
- **Jobs go in the shared agents slice on Linux.** A start never stops that slice, and it keeps the memory limit
  that protects the server. Basis: terminals already do this.
- **Agent decision, pending review: on macOS `job stop` signals the job's whole process group (SIGTERM, SIGKILL
  after 20 s), because with `AbandonProcessGroup` true `launchctl bootout` signals only the job's own process.**
- **Agent decision, pending review: on macOS, processes a command leaves running when it ends keep running, as
  `AbandonProcessGroup` true says, although on Linux they end with the job.**
- **Agent decision, pending review: a macOS job removes itself from launchd when its command ends and keeps the exit
  status in a file, so a status above 128 is shown as a signal.**
- **Agent decision, pending review: a macOS job takes the caller's open-file limit, because launchd's default of
  256 would limit it more than an agent's own processes (R4).**
- **Counts, not names.** The warning names numbers per thread, not command lines, so a command line holding a secret
  is never printed. The classification of "other processes" may be refined by the implementer as long as criterion 7
  holds.
- **Non-interactive restart needs `--yes`.** It matches `banneret update`, which does not restart without a terminal
  or `--yes`. No backwards compatibility applies before launch.
- **No scope to count on three of four systems.** Windows, macOS and Linux with scopes off have no scope, so the
  count walks the server's process tree there, with the cost of one tree read per restart.
- **Counts follow the path.** A launcher swap leaves processes outside the server's tree running on macOS and Linux
  with scopes off, so the warning counts none there rather than overstating what ends. Windows counts them because
  survival is untested. Basis: a warning must say what the restart ends.
- **No job without a user manager.** On Linux with no user manager, `job run` refuses instead of starting a plain
  background process, since a plain process ends with the service without telling anyone. Basis: a job that
  silently does not survive is worse than no job.
- **Names are narrow and homes are hashed.** The allowed characters fit every system's unit, label, task and path
  rules, and the home hash lets two homes share a machine. Basis: a home's agent slice is already named by the same
  hash.
- **Counts come from the machine that restarts.** A remote machine's server counts its own processes, because only
  it can see them; the client asks when the confirmation opens. Basis: counts go stale in seconds.

- Agent decision, pending review: the read counts what R5 lists plus kept jobs; scheduled runs that are due are not
  counted, because the restart mockup does not list them.
- Agent decision, pending review: the read also names up to ten thread titles of the machine that answers (never a
  command line); a linked machine sends counts only.
- Agent decision, pending review: besides the client reading each machine over its own connection (R6), the server
  asks its linked machines for them, only for a person's session, and gives each one 3 s before calling it unknown.
- Agent decision, pending review: any current peer link may read the counts, whatever its access level, because
  they are numbers only.
- Agent decision, pending review: the new per-machine lines replace the dialog's older "N running" cell and its
  "running threads will be interrupted" sentence, including the note that some threads can resume.
- Agent decision, pending review: cancelling says "Nothing changed" only when something would have stopped or could
  not be counted.
- Agent decision, pending review: an update-track switch uses the update's "Stop work and update" label.
- Agent decision, pending review: "other processes" leaves out each agent's own CLI, terminal shells, the preview
  browser and the server's helpers; without agent scopes it is what runs below a CLI known by name.
- Agent decision, pending review: the command line reads the counts from the running server over
  `GET /api/banneret/restart-impact`, which answers any session that may read threads and sends numbers only.
- Agent decision, pending review: a count the command line cannot read is asked about like one above zero, as R6
  says for the app, so the first restart onto a server older than this read needs a yes.
- Agent decision, pending review: `update --yes` prints the counts and restarts.
- Agent decision, pending review: `banneret up`, `service install` and `service uninstall` ask nothing new,
  because R6 does not name them.

## Folds into

[map/desktop-service-cli.md](../map/desktop-service-cli.md): the subsections "Background service" and "CLI" under
Behaviour, and its "Known gaps" entry about restarts, which this PRD closes. The map holds no text on agent scopes
yet, so the folding change adds how they stop, and the two paths (unit restart and launcher swap), to "Background
service".

## Sources

agentScope.ts:103, 134-172, 364-390, 431-470; providerProcesses.ts:90-125; bootService.ts:127-131, 159-263;
Manager.ts:2319-2327, 2943-2949, 3406-3425; update.ts:478-490; service.ts:295-312; AgentScope.ts:11-24;
updateEverything.logic.ts:42-51, 271-274; AcpSessionRuntime.ts:1045-1062; serviceLauncher.ts:787-800, 950,
1368-1370, 1460-1494; selfUpdate.ts:266; agentScope.ts:31-34, 167-189, 197, 225, 443-444.
