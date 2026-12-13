// oxlint-disable effecttsgo/node-builtin-import -- run ids come from the host.
// Banneret Hub: on Windows a job is a one-run scheduled task. Task Scheduler starts it, so it is
// no part of the service's task, and stopping or restarting the service leaves it running. A
// headless console hosts it, so no window opens.
import * as NodeCrypto from "node:crypto";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath, resolveSpawnCommand } from "@t3tools/shared/shell";
import {
  windowsPowerShellEnvironment,
  windowsPowerShellPath,
  windowsSystem32Path,
} from "@t3tools/shared/windowsSystem";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { encodeServiceTask } from "../../cloud/serviceProtocol.ts";
import { stateDirHash } from "../../process/agentSlices.ts";
import * as ProcessRunner from "../../processRunner.ts";
import type { Job, JobFiles, JobHome } from "./Jobs.ts";
import { alreadyRunning, commandNotFound, describeExit, JOB_NAME, JobError } from "./jobShared.ts";

/** How many times a start or a stop is checked, 200 ms apart. */
export const WindowsJobChecks = Context.Reference<number>("t3/banneret/jobs/WindowsJobChecks", {
  defaultValue: () => 150,
});

// Task Scheduler's TASK_STATE: 2 is queued, 4 is running.
const ACTIVE_STATES = new Set(["2", "4"]);

/**
 * What the task runs, in Windows PowerShell 5.1. It reads the spec and deletes it at once, because
 * the spec holds the caller's environment. The command inherits the log as its output handle, so
 * Windows writes the bytes itself. The pid file says the command has started.
 */
export const WINDOWS_JOB_RUNNER = String.raw`param([Parameter(Mandatory = $true)][string]$Spec)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$job = [System.IO.File]::ReadAllText($Spec, $utf8) | ConvertFrom-Json
Remove-Item -LiteralPath $Spec -Force
$log = New-Object System.IO.FileStream($job.logPath, [System.IO.FileMode]::OpenOrCreate, [System.Security.AccessControl.FileSystemRights]::AppendData, [System.IO.FileShare]'ReadWrite, Delete', 1, [System.IO.FileOptions]::None)
$code = 125
try {
  Add-Type -Namespace Banneret -Name JobHandles -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
public static extern bool SetHandleInformation(System.IntPtr handle, int mask, int flags);
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
public static extern bool SetStdHandle(int which, System.IntPtr handle);
'@
  $handle = $log.SafeFileHandle.DangerousGetHandle()
  if (-not ([Banneret.JobHandles]::SetHandleInformation($handle, 1, 1) -and
      [Banneret.JobHandles]::SetStdHandle(-11, $handle) -and
      [Banneret.JobHandles]::SetStdHandle(-12, $handle))) {
    throw 'The log could not be handed to the command.'
  }
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $job.file
  $start.Arguments = $job.arguments
  $start.WorkingDirectory = $job.cwd
  $start.UseShellExecute = $false
  $start.RedirectStandardInput = $true
  $start.EnvironmentVariables.Clear()
  foreach ($variable in $job.environment) { $start.EnvironmentVariables[$variable.name] = $variable.value }
  $process = [System.Diagnostics.Process]::Start($start)
  [System.IO.File]::WriteAllText($job.pidPath, "$PID")
  $process.StandardInput.Close()
  $process.WaitForExit()
  $code = $process.ExitCode
} catch {
  $message = $utf8.GetBytes("The job could not be started: $($_.Exception.Message)" + [Environment]::NewLine)
  $log.Write($message, 0, $message.Length)
  $log.Flush()
} finally {
  [System.IO.File]::WriteAllText($job.exitPath, "exited $code" + [char]10)
}
`;

// These go through `-Command`, which mangles double quotes, so they use none.
const LIST_TASKS = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
foreach ($task in Get-ScheduledTask) {
  if ($task.TaskPath -eq '\\' -and $task.TaskName.StartsWith($env:BANNERET_JOB_PREFIX, [System.StringComparison]::OrdinalIgnoreCase)) {
    '{0}|{1}' -f [int]$task.State, $task.TaskName
  }
}`;

// The command line check keeps a reused process id from being killed.
const KILL_TREE = `$ErrorActionPreference = 'Stop'
$found = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + [int]$env:BANNERET_JOB_PID)
if ($found -and $found.CommandLine -and $found.CommandLine.Contains($env:BANNERET_JOB_RUN)) {
  & ($env:SystemRoot + '\\System32\\taskkill.exe') /PID $found.ProcessId /T /F | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'taskkill failed' }
}`;

// The job folder holds the log and, for a moment, the caller's environment.
const RESTRICT_FOLDER = `$ErrorActionPreference = 'Stop'
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& ($env:SystemRoot + '\\System32\\icacls.exe') $env:BANNERET_JOB_DIR /inheritance:r /grant:r ('*' + $user + ':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'icacls failed' }`;

const JobSpec = Schema.fromJsonString(
  Schema.Struct({
    file: Schema.String,
    arguments: Schema.String,
    cwd: Schema.String,
    environment: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
    logPath: Schema.String,
    pidPath: Schema.String,
    exitPath: Schema.String,
  }),
);
export const encodeJobSpec = Schema.encodeSync(JobSpec);

/** One argument, quoted the way the C runtime reads it back. */
const quoteArgument = (value: string) =>
  value !== "" && !/[\s"]/.test(value)
    ? value
    : `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;

/** A program and its argument line. A `.cmd` or `.bat` runs through cmd.exe, as everywhere else. */
export const windowsCommandLine = Effect.fnUntraced(function* (
  program: string,
  args: ReadonlyArray<string>,
) {
  const spawn = yield* resolveSpawnCommand(program, args);
  return spawn.shell
    ? {
        file: windowsSystem32Path(yield* HostProcess.Environment, "cmd.exe"),
        arguments: `/d /s /c "${spawn.command}"`,
      }
    : { file: spawn.command, arguments: spawn.args.map(quoteArgument).join(" ") };
});

const escapeXml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// No trigger, so the task runs only when asked. Priority 5 is normal; the default 7 is below it.
const taskXml = (input: {
  readonly name: string;
  readonly userId: string;
  readonly command: string;
  readonly arguments: string;
  readonly workingDirectory: string;
}) =>
  [
    `<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">`,
    `  <RegistrationInfo>`,
    `    <Description>Banneret job ${input.name}</Description>`,
    `  </RegistrationInfo>`,
    `  <Triggers />`,
    `  <Principals>`,
    `    <Principal id="Author">`,
    `      <UserId>${escapeXml(input.userId)}</UserId>`,
    `      <LogonType>InteractiveToken</LogonType>`,
    `      <RunLevel>LeastPrivilege</RunLevel>`,
    `    </Principal>`,
    `  </Principals>`,
    `  <Settings>`,
    `    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>`,
    `    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>`,
    `    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>`,
    `    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>`,
    `    <Priority>5</Priority>`,
    `  </Settings>`,
    `  <Actions Context="Author">`,
    `    <Exec>`,
    `      <Command>${escapeXml(input.command)}</Command>`,
    `      <Arguments>${escapeXml(input.arguments)}</Arguments>`,
    `      <WorkingDirectory>${escapeXml(input.workingDirectory)}</WorkingDirectory>`,
    `    </Exec>`,
    `  </Actions>`,
    `</Task>`,
    ``,
  ].join("\n");

const scheduler = Effect.fnUntraced(function* (home: JobHome) {
  const environment = yield* HostProcess.Environment;
  const { USERDOMAIN: domain, USERNAME: user } = environment;
  if (!domain || !user) {
    return yield* new JobError({ reason: "Jobs need USERDOMAIN and USERNAME to be set." });
  }
  const runner = yield* ProcessRunner.ProcessRunner;
  const run = (
    command: string,
    args: ReadonlyArray<string>,
    options?: Pick<ProcessRunner.ProcessRunInput, "env" | "extendEnv">,
  ) =>
    runner
      .run({ command, args, ...options, timeout: "1 minute" })
      .pipe(Effect.mapError((cause) => new JobError({ reason: cause.message })));
  const prefix = `banneret-job-${domain}-${user}-${stateDirHash(home.stateDir)}-`.replace(
    /[\\/:*?"<>|]/g,
    "_",
  );
  const powershell = (script: string, env: NodeJS.ProcessEnv) => {
    const shell = windowsPowerShellPath(environment);
    return run(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      env: windowsPowerShellEnvironment(shell, { ...environment, ...env }),
      extendEnv: false,
    });
  };
  const schtasks = (verb: string, name: string, ...args: Array<string>) =>
    run(windowsSystem32Path(environment, "schtasks.exe"), [verb, "/TN", prefix + name, ...args]);
  /** This home's tasks: job name to task state. */
  const tasks = Effect.gen(function* () {
    const listed = yield* powershell(LIST_TASKS, { BANNERET_JOB_PREFIX: prefix });
    if (listed.code !== 0) {
      return yield* new JobError({ reason: `Could not list jobs: ${listed.stderr.trim()}` });
    }
    return new Map(
      listed.stdout.split(/\r?\n/).flatMap((line) => {
        const [state, task] = line.trim().split("|");
        return task === undefined ? [] : [[task.slice(prefix.length), state!] as const];
      }),
    );
  });
  return { environment, userId: `${domain}\\${user}`, prefix, powershell, schtasks, tasks };
});

const status = Effect.fnUntraced(function* (
  files: JobFiles,
  tasks: ReadonlyMap<string, string>,
  name: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const record = yield* files.record(name);
  const exit =
    record === undefined
      ? ""
      : yield* fs
          .readFileString(files.file(`${name}.${record.runId}.exit`))
          .pipe(Effect.orElseSucceed(() => ""));
  const state = tasks.get(name);
  return {
    record,
    exit,
    registered: state !== undefined,
    // Task Scheduler can still say running for a moment after the exit is written.
    running: state !== undefined && ACTIVE_STATES.has(state) && exit === "",
  };
});

const eventually = Effect.fnUntraced(function* <E, R>(check: Effect.Effect<boolean, E, R>) {
  for (let left = yield* WindowsJobChecks; ; left--) {
    if (yield* check) return true;
    if (left <= 1) return false;
    yield* Effect.sleep("200 millis");
  }
});

export const runWindowsJob = Effect.fn("banneret.jobs.windows.run")(function* (
  home: JobHome,
  files: JobFiles,
  name: string,
  command: ReadonlyArray<string>,
) {
  const windows = yield* scheduler(home);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const before = yield* status(files, yield* windows.tasks, name);
  if (before.running) return yield* alreadyRunning(name);
  const cwd = yield* HostProcess.WorkingDirectory;
  const program = command[0]!;
  const found = yield* resolveCommandPath(
    /[\\/]/.test(program) ? path.resolve(cwd, program) : program,
    { env: windows.environment },
  );
  if (found === null) return yield* commandNotFound(program);
  const line = yield* windowsCommandLine(found, command.slice(1));

  yield* fs.makeDirectory(files.directory, { recursive: true });
  const restricted = yield* windows.powershell(RESTRICT_FOLDER, {
    BANNERET_JOB_DIR: files.directory,
  });
  if (restricted.code !== 0) {
    return yield* new JobError({
      reason: `The job was not started, because its folder could not be made private: ${restricted.stderr.trim()}`,
    });
  }
  if (before.registered) yield* windows.schtasks("/Delete", name, "/F");

  const runId = NodeCrypto.randomUUID().slice(0, 8);
  const runFile = (extension: string) => files.file(`${name}.${runId}.${extension}`);
  const logPath = files.logPath(name);
  const startedAt = DateTime.formatIso(yield* DateTime.now);
  const start = Effect.gen(function* () {
    yield* fs.writeFileString(runFile("ps1"), WINDOWS_JOB_RUNNER);
    yield* fs.writeFileString(
      runFile("spec"),
      encodeJobSpec({
        ...line,
        cwd,
        environment: Object.entries(windows.environment).flatMap(([key, value]) =>
          // Names starting with = are cmd.exe's own, and ELECTRON_RUN_AS_NODE is the server's.
          value === undefined || key.startsWith("=") || key === "ELECTRON_RUN_AS_NODE"
            ? []
            : [{ name: key, value }],
        ),
        logPath,
        pidPath: runFile("pid"),
        exitPath: runFile("exit"),
      }),
    );
    const shell = windowsPowerShellPath(windows.environment);
    yield* fs.writeFile(
      runFile("xml"),
      encodeServiceTask(
        taskXml({
          name,
          userId: windows.userId,
          command: windowsSystem32Path(windows.environment, "conhost.exe"),
          arguments: `--headless "${shell}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${runFile("ps1")}" "${runFile("spec")}"`,
          workingDirectory: files.directory,
        }),
      ),
    );
    // Without /F a task that exists is never replaced, so two starts of one name cannot both win.
    const created = yield* windows.schtasks("/Create", name, "/XML", runFile("xml"));
    if (created.code !== 0) {
      return yield* new JobError({
        reason: `Could not create the job's task: ${created.stderr.trim()}`,
      });
    }
    yield* Effect.gen(function* () {
      const ran = yield* windows.schtasks("/Run", name);
      if (ran.code !== 0) {
        return yield* new JobError({ reason: `Could not start the job: ${ran.stderr.trim()}` });
      }
      const answered = yield* eventually(
        Effect.zipWith(fs.exists(runFile("exit")), fs.exists(runFile("pid")), (a, b) => a || b),
      );
      if (!answered) {
        return yield* new JobError({
          reason:
            "The job was not started, because Task Scheduler did not run it. A job needs this user to be signed in to Windows.",
        });
      }
      if (!(yield* fs.exists(runFile("pid")))) {
        const log = yield* fs.readFileString(logPath).pipe(Effect.orElseSucceed(() => ""));
        return yield* new JobError({
          reason: `Could not start the job: ${log.trim().split(/\r?\n/).at(-1) ?? ""}`,
        });
      }
    }).pipe(
      Effect.onError(() =>
        windows
          .schtasks("/End", name)
          .pipe(Effect.andThen(windows.schtasks("/Delete", name, "/F")), Effect.ignore),
      ),
    );
  });
  yield* start.pipe(Effect.onError(() => Effect.ignore(files.removeRun(name, runId))));
  yield* fs.remove(runFile("xml"), { force: true });
  yield* files.writeRecord(name, { runId, startedAt });
  if (before.record !== undefined) yield* files.removeRun(name, before.record.runId);
  return { logPath };
});

export const listWindowsJobs = Effect.fn("banneret.jobs.windows.list")(function* (
  home: JobHome,
  files: JobFiles,
) {
  const windows = yield* scheduler(home);
  const fs = yield* FileSystem.FileSystem;
  const stored = (yield* fs.exists(files.directory))
    ? yield* fs.readDirectory(files.directory)
    : [];
  const tasks = yield* windows.tasks;
  // A running task counts without a record, in case its start was cut off before writing one.
  const names = new Set([
    ...stored.flatMap((entry) => (entry.endsWith(".json") ? [entry.slice(0, -5)] : [])),
    ...tasks.keys(),
  ]);
  const jobs: Array<Job> = [];
  for (const name of [...names].filter((entry) => JOB_NAME.test(entry)).sort()) {
    const job = yield* status(files, tasks, name);
    if (!job.running && job.record === undefined) continue;
    jobs.push({
      name,
      running: job.running,
      state: job.running ? "running" : describeExit(job.exit),
      startedAt: job.record?.startedAt ?? "unknown",
      logPath: files.logPath(name),
    });
  }
  return jobs;
});

export const stopWindowsJob = Effect.fn("banneret.jobs.windows.stop")(function* (
  home: JobHome,
  files: JobFiles,
  name: string,
) {
  const windows = yield* scheduler(home);
  const fs = yield* FileSystem.FileSystem;
  const job = yield* status(files, yield* windows.tasks, name);
  if (!job.registered && job.record === undefined) {
    return yield* new JobError({ reason: `No job named ${name}.` });
  }
  if (job.running) {
    // Ending a task need not end what it started, so the process tree is killed first.
    if (job.record !== undefined) {
      const run = `${name}.${job.record.runId}.`;
      const pid = yield* fs
        .readFileString(files.file(`${run}pid`))
        .pipe(Effect.orElseSucceed(() => ""));
      if (/^\d+$/.test(pid.trim())) {
        const killed = yield* windows.powershell(KILL_TREE, {
          BANNERET_JOB_PID: pid.trim(),
          BANNERET_JOB_RUN: run,
        });
        if (killed.code !== 0) {
          return yield* new JobError({
            reason: `Could not stop ${name}: ${killed.stderr.trim()}`,
          });
        }
      }
    }
    yield* windows.schtasks("/End", name);
    const ended = yield* eventually(
      windows.tasks.pipe(Effect.map((tasks) => !ACTIVE_STATES.has(tasks.get(name) ?? ""))),
    );
    if (!ended) {
      return yield* new JobError({ reason: `Could not stop ${name}: its task is still running.` });
    }
  }
  if (job.registered) {
    const deleted = yield* windows.schtasks("/Delete", name, "/F");
    if (deleted.code !== 0) {
      return yield* new JobError({
        reason: `Could not remove the task of ${name}: ${deleted.stderr.trim()}`,
      });
    }
  }
  if (job.record !== undefined) {
    yield* files.removeRun(name, job.record.runId);
    yield* fs.remove(files.file(`${name}.json`), { force: true });
  }
  return job.running ? ("stopped" as const) : ("forgotten" as const);
});

/** Lists this home's jobs without `banneret`, which an uninstall removes. */
export const windowsListCommand = (home: JobHome) =>
  scheduler(home).pipe(Effect.map((windows) => `Get-ScheduledTask -TaskName '${windows.prefix}*'`));
