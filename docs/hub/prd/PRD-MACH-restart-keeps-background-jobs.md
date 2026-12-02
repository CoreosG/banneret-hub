# PRD-MACH-restart-keeps-background-jobs: a service restart keeps (or warns about) agents' background jobs

## Status

Approved PRD · 2026-12-02. Not built.

## Current behaviour

A person who starts a long job from a Hub thread (a build, a test loop, a watcher) loses it when the service
restarts, for example during an update. What dies depends on the system. Citations in this section are at fork
`73430f9d41`.

**Linux, with agent scopes on** (a systemd user manager, `XDG_RUNTIME_DIR`, `systemd-run` and `systemctl` are
found; scopes are Linux only [apps/server/src/process/agentScope.ts:103]):

- An agent's CLI and every process it starts (`tmux`, `nohup`, `setsid` daemons) run in a transient scope
  `t3code-<name>-<id>.scope` under a slice owned by this home
  [agentScope.ts:431-470]. The scope is not in the service's cgroup, so stopping the service unit does not signal
  it. The unit is `KillMode=mixed` with `OOMPolicy=continue`
  [apps/server/src/cloud/bootService.ts:127-131].
- Those processes still die:
  - When the agent's session ends, the adapter stops its scope, which reaps every process in it, including
    `setsid` descendants [agentScope.ts:364-390; apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts:1803-1819;
    packages/shared/src/AgentScope.ts:20-24].
  - When a server starts, it stops the whole slice of the previous server, so that two copies of one session never
    work in the same worktree. It skips this when another live server owns the same state folder
    [agentScope.ts:134-163, 172].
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

**Linux, with agent scopes off:** commands run without a scope [agentScope.ts:443], so they are children of the server
inside the service's own cgroup. A restart ends them, because systemd kills what is left in the cgroup
[bootService.ts:127-131].

**macOS:** the service is one launchd job. The plist sets no `AbandonProcessGroup`, so launchd's default applies and
it ends the job's remaining processes when the job exits [bootService.ts:159-210; comment at 163-166]. No scopes
exist [agentScope.ts:103]. Whether a daemonized job (`tmux`) leaves that process group has no test.

**Windows:** the service is one scheduled task, `IgnoreNew`, with no time limit [bootService.ts:218-263]. Whether
ending the task ends the processes it started has no test. The server's own process-tree kill uses `taskkill /T /F`
[packages/provider-acp/src/server/AcpSessionRuntime.ts:1045-1062]. No scopes exist.

**What a person is told:** `banneret update` says that a restart "interrupts anything running in it: agent turns,
terminals, remote clients", and asks once [apps/server/src/cli/update.ts:478-490]. It names no count.
`banneret service restart` asks nothing [apps/server/src/cli/service.ts:295-312]. The sidebar's Update everything and
the desktop app's reinstall restart every server they host without naming what is running
[apps/web/src/components/sidebar/updateEverything.logic.ts:42-51, 271-274].

## Requirements

- **R1 (mechanism).** `banneret job run <name> -- <command…>` starts the command as its own job, which a service
  stop, restart, update, uninstall or later start never signals. It keeps the caller's working folder and
  environment, appends output to `~/.banneret/jobs/<name>.log`, and prints the name. A name already running is
  refused. Per system:
  - Linux: a transient user service `banneret-job-<name>.service` started with `systemd-run --user --collect`,
    in the shared agents slice that terminals use, so the agents' memory and CPU limits apply to it (R4);
  - macOS: a launchd job `<service label>.job.<name>` bootstrapped from a plist kept under `~/.banneret/jobs/`, with
    `RunAtLoad`, no `KeepAlive` and `AbandonProcessGroup` true;
  - Windows: a one-run scheduled task `banneret-job-<domain>-<user>-<name>` with no time limit, started at once.
- **R2 (mechanism).** `banneret job list` shows each job's name, state (running, or exited with its code), start
  time and log path. `banneret job stop <name>` stops a running job, or forgets an exited one, and removes its
  unit, plist or task. Jobs are listed whatever started them.
- **R3 (mechanism).** The Hub never signals a job it did not stop on request. `banneret service uninstall` and
  `banneret uninstall` leave jobs running and print how many.
- **R4 (safety).** On Linux a job runs inside the agents' slice limits. On macOS and Windows nothing limits a job
  beyond what an agent's own processes have there, and the page for each says so.
- **R5 (safety).** Before a restart that would end running work, the Hub counts what it would end and says so:
  - the counts are agent turns running, terminals with a running command, and other processes started by agents
    that a restart ends, with the number of threads they belong to;
  - Linux counts the members of the agent scopes and of the terminals' shells; macOS and Windows count the
    descendants of the server process, leaving out agent CLIs and terminal shells;
  - a job from R1 is never counted, and the warning says how many jobs keep running.
- **R6 (safety).** `banneret service restart`, `banneret service stop`, `banneret update` with a service restart,
  the sidebar's Update everything and the desktop app's reinstall show R5's counts first. A person can cancel with
  nothing changed. When the count is above zero the confirmation defaults to no. Without a terminal, `service
  restart` and `service stop` need `--yes`; without it they print the counts, change nothing and exit non-zero.
  With a count of zero nothing new is asked.
- **R7 (mechanism).** The contributor rules and the Hub's own skill for its documents tell agents that a job
  that must survive a restart runs as its own job, and that background shells started from a thread die with the
  service.

## Acceptance criteria

1. On Linux with scopes on, `banneret job run build -- sleep 600` then `banneret service restart --yes` leaves the
   `sleep` running with the same process id; `banneret job list` shows it running.
2. The same on a Linux machine whose scopes are off: the job survives, and an unwrapped `sleep 600 &` started from
   an agent's shell does not.
3. On Linux, the job's cgroup is under the shared agents slice, and `systemctl --user show` on it reports that
   slice's `MemoryMax`.
4. On macOS, `banneret job run` then `launchctl bootout` of the service leaves the job running, and `job list` shows
   it. The same job, started as a plain child of an agent's shell, is gone after the service restart.
5. On Windows, `banneret job run` then ending the service's task leaves the job's process running, and `job list`
   shows it.
6. `banneret job stop <name>` ends a running job and leaves no unit, plist or task. Stopping a name that does not
   exist exits non-zero.
7. With one agent turn running and one process an agent backgrounded, `banneret service restart` prints "1 agent
   turn running, 1 other process in 1 thread" and asks, defaulting to no. Answering no changes nothing.
8. With a count of zero, `banneret service restart` behaves as before. With a count above zero and no terminal, it
   exits non-zero without restarting, and with `--yes` it restarts.
9. `banneret update` that restarts the service shows the same counts in its existing confirmation.
10. A job started by `banneret job run` is not in the count, and the warning says how many jobs keep running.
11. Uninstalling the service leaves a running job, and the command says how many are still running.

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

- **Command, not a setting.** Agent shells are children of a provider's CLI, which the Hub does not start and cannot
  tell a long job from a short one. A per-job command is the one mechanism that works on all three systems.
  Basis: the issue's "mechanism only, no policy".
- **Windows through a scheduled task.** A task is independent of the service's task, so ending one does not end the
  other. Whether `/End` of the service's task leaves it untouched needs a run on a real Windows machine; criterion 5
  is that run.
- **macOS plist kept out of `LaunchAgents`.** The job runs until it ends or the person signs out, and does not start
  at the next login. Basis: a restart-surviving job is not a login item.
- **Jobs go in the shared agents slice on Linux.** A start never stops that slice, and it keeps the memory limit
  that protects the server. Basis: terminals already do this.
- **Counts, not names.** The warning names numbers per thread, not command lines, so a command line holding a secret
  is never printed. The classification of "other processes" may be refined by the implementer as long as criterion 7
  holds.
- **Non-interactive restart needs `--yes`.** It matches `banneret update`, which does not restart without a terminal
  or `--yes`. No backwards compatibility applies before launch.
- **Windows and macOS have no scope to count.** The count walks the server's process tree there, with the cost of
  one tree read per restart.

## Folds into

[map/desktop-service-cli.md](../map/desktop-service-cli.md), sections Background service and CLI. The stopping
rules for agent scopes are described in the same section.

## Sources

agentScope.ts:103, 134-172, 364-390, 431-470; providerProcesses.ts:90-125; bootService.ts:127-131, 159-263;
Manager.ts:2319-2327, 2943-2949, 3406-3425; update.ts:478-490; service.ts:295-312; AgentScope.ts:11-24;
updateEverything.logic.ts:42-51, 271-274; AcpSessionRuntime.ts:1045-1062.
