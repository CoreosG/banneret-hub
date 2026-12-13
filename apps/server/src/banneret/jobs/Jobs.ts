// oxlint-disable effecttsgo/node-builtin-import -- run ids and RAM size come from the host.
// Banneret Hub: a job is a command that outlives the server. On Linux it is its own systemd user
// service in the shared agents slice, which no server start or stop signals. macOS and Windows have
// their own files, launchdJobs.ts and windowsJobs.ts.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  AGENT_SLICE,
  AGENTS_PARENT_PROPERTIES,
  AGENTS_PARENT_SLICE,
  agentSliceMemoryLimits,
  readHasSwap,
  stateDirHash,
} from "../../process/agentSlices.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { launchdJobPrefix, listLaunchdJobs, runLaunchdJob, stopLaunchdJob } from "./launchdJobs.ts";
import { alreadyRunning, commandNotFound, describeExit, JOB_NAME, JobError } from "./jobShared.ts";
import {
  listWindowsJobs,
  runWindowsJob,
  stopWindowsJob,
  windowsListCommand,
} from "./windowsJobs.ts";
import { retryLockedRename } from "../retryLockedRename.ts";

/** Where jobs run and which slices get the agents' limits. Tests point it away from live agents. */
export const JobSlices = Context.Reference<{ readonly jobs: string; readonly parent: string }>(
  "t3/banneret/jobs/JobSlices",
  { defaultValue: () => ({ jobs: AGENT_SLICE, parent: AGENTS_PARENT_SLICE }) },
);

/** The cgroup filesystem. Tests point it at their own. */
export const CgroupRoot = Context.Reference<string>("t3/banneret/jobs/CgroupRoot", {
  defaultValue: () => "/sys/fs/cgroup",
});

export interface JobHome {
  readonly baseDir: string;
  readonly stateDir: string;
}

export interface Job {
  readonly name: string;
  readonly running: boolean;
  /** `running`, or how it ended. */
  readonly state: string;
  readonly startedAt: string;
  readonly logPath: string;
}

const RUNNING_STATES = new Set(["active", "activating", "reloading", "deactivating"]);

// systemd runs this as ExecStopPost, so a killed command is recorded too.
const EXIT_SCRIPT = ".exit.sh";
const EXIT_SCRIPT_SOURCE = `printf '%s %s\\n' "$EXIT_CODE" "$EXIT_STATUS" >"$1"\n`;

// What systemd sets per unit stays the job's own, ELECTRON_RUN_AS_NODE is the server's, and the
// shell refuses to assign the rest (dash exits on an OPTIND that is not a number).
const SKIPPED_ENVIRONMENT = new Set([
  "ELECTRON_RUN_AS_NODE",
  "INVOCATION_ID",
  "JOURNAL_STREAM",
  "LISTEN_FDNAMES",
  "LISTEN_FDS",
  "LISTEN_PID",
  "MAINPID",
  "MANAGERPID",
  "MEMORY_PRESSURE_WATCH",
  "MEMORY_PRESSURE_WRITE",
  "NOTIFY_SOCKET",
  "SYSTEMD_EXEC_PID",
  "BASHOPTS",
  "BASH_VERSINFO",
  "EUID",
  "OPTIND",
  "PPID",
  "SHELLOPTS",
  "UID",
  "_",
]);

const quoteShell = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The caller's folder, environment and command as a script, so systemd expands none of them and no
 * environment value shows in a process list or the unit's properties. It removes itself once read.
 */
export function jobScript(input: {
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly logPath: string;
  readonly command: ReadonlyArray<string>;
}) {
  const exports = Object.entries(input.environment).flatMap(([name, value]) =>
    value === undefined || SKIPPED_ENVIRONMENT.has(name) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
      ? []
      : [`export ${name}=${quoteShell(value)}`],
  );
  return [
    'rm -f -- "$0"',
    `exec >>${quoteShell(input.logPath)} 2>&1`,
    ...exports,
    `cd -- ${quoteShell(input.cwd)} || exit 125`,
    `exec ${input.command.map(quoteShell).join(" ")}`,
    "",
  ].join("\n");
}

const JobRecord = Schema.fromJsonString(
  Schema.Struct({ runId: Schema.String, startedAt: Schema.String }),
);
const decodeRecord = Schema.decodeUnknownOption(JobRecord);
const encodeRecord = Schema.encodeSync(JobRecord);

const checkName = (name: string) =>
  JOB_NAME.test(name)
    ? Effect.void
    : Effect.fail(
        new JobError({
          reason: `Invalid job name ${JSON.stringify(name)}. A job name is 1 to 32 characters from a-z, 0-9 and -, and starts with a letter or a digit.`,
        }),
      );

export const jobFiles = Effect.fn("banneret.jobs.files")(function* (home: JobHome) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hash = stateDirHash(home.stateDir);
  const directory = path.join(home.baseDir, "jobs", hash);
  const file = (name: string) => path.join(directory, name);
  const unitPrefix = `banneret-job-${hash}-`;
  const record = (name: string) =>
    fs.readFileString(file(`${name}.json`)).pipe(
      Effect.map(decodeRecord),
      Effect.orElseSucceed(() => Option.none()),
      Effect.map(Option.getOrUndefined),
    );
  const writeRecord = Effect.fnUntraced(function* (
    name: string,
    value: { readonly runId: string; readonly startedAt: string },
  ) {
    const pending = file(`${name}.${value.runId}.pending`);
    yield* fs.writeFileString(pending, encodeRecord(value));
    yield* retryLockedRename(fs.rename(pending, file(`${name}.json`)));
  });
  const removeRun = (name: string, runId: string) =>
    Effect.forEach(
      // `sh` is Linux's and macOS's; `plist` is macOS's; `ps1`, `spec`, `xml` and `pid` are Windows'.
      ["sh", "exit", "plist", "ps1", "spec", "xml", "pid"],
      (extension) => fs.remove(file(`${name}.${runId}.${extension}`), { force: true }),
      { discard: true },
    );
  return {
    hash,
    directory,
    file,
    unitPrefix,
    unit: (name: string) => `${unitPrefix}${name}.service`,
    logPath: (name: string) => file(`${name}.log`),
    record,
    writeRecord,
    removeRun,
  };
});

export type JobFiles = Effect.Success<ReturnType<typeof jobFiles>>;

/** Fails, having created nothing, unless this machine can run a job. */
const userManager = Effect.fn("banneret.jobs.userManager")(function* () {
  if ((yield* HostProcess.Platform) !== "linux") {
    return yield* new JobError({
      reason: "Jobs are only available on Linux, macOS and Windows so far.",
    });
  }
  const unavailable = (why: string) =>
    new JobError({ reason: `No systemd user manager is available: ${why}` });
  const environment = yield* HostProcess.Environment;
  if (!environment.XDG_RUNTIME_DIR) return yield* unavailable("XDG_RUNTIME_DIR is not set.");
  const systemctlPath = yield* resolveCommandPath("systemctl", { env: environment });
  const systemdRunPath = yield* resolveCommandPath("systemd-run", { env: environment });
  if (systemctlPath === null || systemdRunPath === null) {
    return yield* unavailable("systemctl or systemd-run was not found.");
  }
  const runner = yield* ProcessRunner.ProcessRunner;
  const run = (command: string, args: ReadonlyArray<string>, timeout: Duration.Input) =>
    runner
      .run({ command, args, timeout })
      .pipe(Effect.mapError((cause) => new JobError({ reason: cause.message })));
  const systemctl = (args: ReadonlyArray<string>, timeout: Duration.Input = "10 seconds") =>
    run(systemctlPath, ["--user", ...args], timeout);
  const probe = yield* systemctl(["show", "--property=Version"]);
  if (probe.code !== 0) return yield* unavailable(probe.stderr.trim());
  return {
    systemctl,
    systemdRun: (args: ReadonlyArray<string>) => run(systemdRunPath, args, "30 seconds"),
    unitState: Effect.fnUntraced(function* (unit: string) {
      const shown = yield* systemctl(["show", unit, "--property=ActiveState,ActiveEnterTimestamp"]);
      if (shown.code !== 0) {
        return yield* new JobError({ reason: `Could not read ${unit}: ${shown.stderr.trim()}` });
      }
      const value = (key: string) =>
        new RegExp(`^${key}=(.*)$`, "m").exec(shown.stdout)?.[1]?.trim() ?? "";
      return {
        running: RUNNING_STATES.has(value("ActiveState")),
        since: value("ActiveEnterTimestamp"),
      };
    }),
  };
});

/** The script runs the command from the caller's folder, searching the caller's PATH. */
export const requireCommand = Effect.fnUntraced(function* (command: string) {
  const cwd = yield* HostProcess.WorkingDirectory;
  const target = command.includes("/") && !command.startsWith("/") ? `${cwd}/${command}` : command;
  const found = yield* resolveCommandPath(target, { env: yield* HostProcess.Environment });
  if (found === null) return yield* commandNotFound(command);
});

/**
 * `set-property MemoryMax=` succeeds on a user manager without the memory controller, and then
 * nothing enforces the limit.
 */
const requireMemoryController = Effect.fnUntraced(function* (managerCgroup: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const controllers = managerCgroup
    ? yield* fs
        .readFileString(path.join(yield* CgroupRoot, managerCgroup, "cgroup.controllers"))
        .pipe(Effect.orElseSucceed(() => ""))
    : "";
  if (!controllers.trim().split(/\s+/).includes("memory")) {
    return yield* new JobError({
      reason:
        "The job was not started, because the systemd user manager has no memory controller, so the job's memory limit would not be enforced. Delegate the memory controller to user@.service, then try again.",
    });
  }
});

export const runJob = Effect.fn("banneret.jobs.run")(function* (
  home: JobHome,
  name: string,
  command: ReadonlyArray<string>,
) {
  yield* checkName(name);
  if (command.length === 0) {
    return yield* new JobError({
      reason: "Give the command after --: banneret job run <name> -- <command…>",
    });
  }
  if ((yield* HostProcess.Platform) === "win32") {
    return yield* runWindowsJob(home, yield* jobFiles(home), name, command);
  }
  if ((yield* HostProcess.Platform) === "darwin") {
    return yield* runLaunchdJob(home, name, command);
  }
  const manager = yield* userManager();
  const files = yield* jobFiles(home);
  const fs = yield* FileSystem.FileSystem;
  const unit = files.unit(name);
  if ((yield* manager.unitState(unit)).running) return yield* alreadyRunning(name);
  yield* requireCommand(command[0]!);
  const managerCgroup = yield* manager.systemctl(["show", "--property=ControlGroup", "--value"]);
  yield* requireMemoryController(managerCgroup.stdout.trim());

  // Agent scopes set these only when one starts, which may not have happened since boot.
  const slices = yield* JobSlices;
  const memory = agentSliceMemoryLimits(NodeOS.totalmem(), yield* readHasSwap(fs));
  const limited = yield* manager.systemctl([
    "set-property",
    "--runtime",
    slices.jobs,
    `MemoryHigh=${memory.high}`,
    `MemoryMax=${memory.max}`,
  ]);
  if (limited.code !== 0) {
    return yield* new JobError({
      reason: `The job was not started, because the memory limit of ${slices.jobs} could not be set: ${limited.stderr.trim()}`,
    });
  }
  const weighted = yield* manager.systemctl([
    "set-property",
    "--runtime",
    slices.parent,
    ...AGENTS_PARENT_PROPERTIES,
  ]);
  if (weighted.code !== 0) {
    yield* Console.error(`Could not lower the CPU weight of jobs: ${weighted.stderr.trim()}`);
  }

  const runId = NodeCrypto.randomUUID().slice(0, 8);
  const script = `${name}.${runId}.sh`;
  yield* fs.makeDirectory(files.directory, { recursive: true, mode: 0o700 });
  yield* fs.writeFileString(files.file(EXIT_SCRIPT), EXIT_SCRIPT_SOURCE);
  const source = jobScript({
    cwd: yield* HostProcess.WorkingDirectory,
    environment: yield* HostProcess.Environment,
    logPath: files.logPath(name),
    command,
  });
  const startedAt = DateTime.formatIso(yield* DateTime.now);
  yield* Effect.gen(function* () {
    yield* fs.writeFileString(files.file(script), source, { mode: 0o600 });
    // systemd refuses a unit name that is loaded, so two starts of one name cannot both succeed.
    const started = yield* manager.systemdRun([
      "--user",
      "--quiet",
      "--collect",
      `--unit=${unit}`,
      `--slice=${slices.jobs}`,
      `--description=Banneret job ${name}`,
      `--working-directory=${files.directory}`,
      `--property=ExecStopPost=/bin/sh ./${EXIT_SCRIPT} ${name}.${runId}.exit`,
      "--",
      "/bin/sh",
      `./${script}`,
    ]);
    if (started.code === 0) return;
    if ((yield* manager.unitState(unit)).running) return yield* alreadyRunning(name);
    return yield* new JobError({ reason: `Could not start the job: ${started.stderr.trim()}` });
  }).pipe(
    // The script holds the caller's environment, so a start that did not happen leaves none.
    Effect.onError(() => Effect.ignore(files.removeRun(name, runId))),
  );
  const previous = yield* files.record(name);
  yield* files.writeRecord(name, { runId, startedAt });
  if (previous !== undefined) yield* files.removeRun(name, previous.runId);
  return { logPath: files.logPath(name) };
});

/** This home's jobs, whoever started them. */
export const listJobs = Effect.fn("banneret.jobs.list")(function* (home: JobHome) {
  if ((yield* HostProcess.Platform) === "win32") {
    return yield* listWindowsJobs(home, yield* jobFiles(home));
  }
  if ((yield* HostProcess.Platform) === "darwin") return yield* listLaunchdJobs(home);
  const manager = yield* userManager();
  const files = yield* jobFiles(home);
  const fs = yield* FileSystem.FileSystem;
  const stored = (yield* fs.exists(files.directory))
    ? yield* fs.readDirectory(files.directory)
    : [];
  const units = yield* manager.systemctl([
    "list-units",
    "--all",
    "--plain",
    "--no-legend",
    "--full",
    `${files.unitPrefix}*.service`,
  ]);
  if (units.code !== 0) {
    return yield* new JobError({ reason: `Could not list jobs: ${units.stderr.trim()}` });
  }
  // A running unit counts without a record, in case its start was cut off before writing one.
  const names = new Set([
    ...stored.flatMap((entry) => (entry.endsWith(".json") ? [entry.slice(0, -5)] : [])),
    ...units.stdout.split("\n").flatMap((line) => {
      const unit = line.trim().split(/\s+/)[0] ?? "";
      return unit.startsWith(files.unitPrefix)
        ? [unit.slice(files.unitPrefix.length, -".service".length)]
        : [];
    }),
  ]);
  const jobs: Array<Job> = [];
  for (const name of [...names].filter((entry) => JOB_NAME.test(entry)).sort()) {
    const unit = yield* manager.unitState(files.unit(name));
    const record = yield* files.record(name);
    if (!unit.running && record === undefined) continue;
    const state = unit.running
      ? "running"
      : describeExit(
          yield* fs
            .readFileString(files.file(`${name}.${record!.runId}.exit`))
            .pipe(Effect.orElseSucceed(() => "")),
        );
    jobs.push({
      name,
      running: unit.running,
      state,
      startedAt: record?.startedAt ?? unit.since,
      logPath: files.logPath(name),
    });
  }
  return jobs;
});

/** Stops a running job, or forgets an exited one. Its log stays. */
export const stopJob = Effect.fn("banneret.jobs.stop")(function* (home: JobHome, name: string) {
  yield* checkName(name);
  if ((yield* HostProcess.Platform) === "win32") {
    return yield* stopWindowsJob(home, yield* jobFiles(home), name);
  }
  if ((yield* HostProcess.Platform) === "darwin") return yield* stopLaunchdJob(home, name);
  const manager = yield* userManager();
  const files = yield* jobFiles(home);
  const fs = yield* FileSystem.FileSystem;
  const unit = files.unit(name);
  const { running } = yield* manager.unitState(unit);
  const record = yield* files.record(name);
  if (!running && record === undefined) {
    return yield* new JobError({ reason: `No job named ${name}.` });
  }
  if (running) {
    // systemd waits 90 s before it kills a job that ignores SIGTERM.
    const stopped = yield* manager.systemctl(["stop", unit], "2 minutes");
    if (stopped.code !== 0 && (yield* manager.unitState(unit)).running) {
      return yield* new JobError({ reason: `Could not stop ${name}: ${stopped.stderr.trim()}` });
    }
  }
  if (record !== undefined) {
    yield* files.removeRun(name, record.runId);
    yield* fs.remove(files.file(`${name}.json`), { force: true });
  }
  return running ? ("stopped" as const) : ("forgotten" as const);
});

/** An uninstall leaves jobs running, so it says how many. */
export const reportRunningJobs = Effect.fn("banneret.jobs.reportRunning")(
  function* (home: JobHome) {
    const fs = yield* FileSystem.FileSystem;
    const files = yield* jobFiles(home);
    if (!(yield* fs.exists(files.directory))) return;
    const running = (yield* listJobs(home)).filter((job) => job.running).length;
    if (running === 0) return;
    const list =
      (yield* HostProcess.Platform) === "win32"
        ? yield* windowsListCommand(home)
        : (yield* HostProcess.Platform) === "darwin"
          ? `launchctl list | grep ${launchdJobPrefix(files.hash)}`
          : `systemctl --user list-units '${files.unitPrefix}*'`;
    yield* Console.log(
      `${running} ${running === 1 ? "job keeps" : "jobs keep"} running. List them with: ${list}`,
    );
  },
  // The uninstall has already happened, so a failed count must not fail the command.
  Effect.catch((error) =>
    Console.log(`Could not check whether jobs are still running: ${error.message}`),
  ),
  Effect.provide(ProcessRunner.layer),
);
