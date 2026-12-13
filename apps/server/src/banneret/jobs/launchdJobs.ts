// oxlint-disable effecttsgo/node-builtin-import -- run ids and the user id come from the host.
// Banneret Hub: jobs on macOS. A job is its own launchd agent in the user's login session, so
// stopping or restarting the server's agent never signals it. Its plist stays in the jobs folder,
// outside LaunchAgents, so no later login starts it again.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as ProcessRunner from "../../processRunner.ts";
import { BOOT_SERVICE_LAUNCHD_LABEL } from "../service/identity.ts";
import { type Job, jobFiles, type JobHome, jobScript, requireCommand } from "./Jobs.ts";
import { alreadyRunning, describeExit, JOB_NAME, JobError } from "./jobShared.ts";

const LAUNCHCTL = "/bin/launchctl";
/** `launchctl print` exits with this when the domain holds no job of that label. */
const NOT_LOADED = 113;
const STOP_POLL = "200 millis";
// Polls before a job that ignores SIGTERM is killed (20 s), then before giving up (5 s).
const TERM_POLLS = 100;
const KILL_POLLS = 25;

// The job's own process. It runs the job's script, records how it ended, then removes the job from
// launchd so the name is free again. A status above 128 is how a shell reports a signal. launchd
// starts a job with 256 open files, so it first takes the caller's limit.
const WRAPPER = [
  'ulimit -n "$4" 2>/dev/null',
  '/bin/sh "$1"',
  "status=$?",
  'if [ "$status" -gt 128 ] && signal=$(kill -l "$status" 2>/dev/null); then',
  `  printf 'killed %s\\n' "$signal" >"$2"`,
  "else",
  `  printf 'exited %s\\n' "$status" >"$2"`,
  "fi",
  `exec ${LAUNCHCTL} bootout "$3"`,
].join("\n");

export const launchdJobPrefix = (hash: string) => `${BOOT_SERVICE_LAUNCHD_LABEL}.job.${hash}.`;

/** This process's open-file limit, which Node raises at start, as agents' processes inherit it. */
const openFileLimit = () => {
  const report = process.report.getReport() as {
    userLimits?: { open_files?: { soft?: number | string } };
  };
  return String(report.userLimits?.open_files?.soft ?? "");
};

const escapeXml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// `AbandonProcessGroup` keeps launchd from killing what a command leaves running when it ends.
// `Interactive` avoids the throttling launchd applies to background work.
function renderJobPlist(label: string, programArguments: ReadonlyArray<string>) {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
    `<plist version="1.0">`,
    `<dict>`,
    `  <key>Label</key>`,
    `  <string>${escapeXml(label)}</string>`,
    `  <key>ProgramArguments</key>`,
    `  <array>`,
    ...programArguments.map((argument) => `    <string>${escapeXml(argument)}</string>`),
    `  </array>`,
    `  <key>RunAtLoad</key>`,
    `  <true/>`,
    `  <key>AbandonProcessGroup</key>`,
    `  <true/>`,
    `  <key>ProcessType</key>`,
    `  <string>Interactive</string>`,
    `</dict>`,
    `</plist>`,
    ``,
  ].join("\n");
}

/** Fails, having created nothing, unless this user has a login session to hold the job. */
const launchd = Effect.fn("banneret.jobs.launchd")(function* (home: JobHome) {
  const files = yield* jobFiles(home);
  const runner = yield* ProcessRunner.ProcessRunner;
  const run = (command: string, args: ReadonlyArray<string>) =>
    runner
      .run({ command, args, timeout: "30 seconds", outputMode: "truncate" })
      .pipe(Effect.mapError((cause) => new JobError({ reason: cause.message })));
  const domain = `gui/${NodeOS.userInfo().uid}`;
  const probe = yield* run(LAUNCHCTL, ["print", domain]);
  if (probe.code !== 0) {
    return yield* new JobError({
      reason: `No launchd login session is available. Log in to this Mac's desktop, then try again. ${probe.stderr.trim()}`,
    });
  }
  const label = (name: string) => `${launchdJobPrefix(files.hash)}${name}`;
  const target = (name: string) => `${domain}/${label(name)}`;
  return {
    files,
    label,
    target,
    state: Effect.fnUntraced(function* (name: string) {
      const shown = yield* run(LAUNCHCTL, ["print", target(name)]);
      if (shown.code === NOT_LOADED) return { loaded: false, running: false, pid: undefined };
      if (shown.code !== 0) {
        return yield* new JobError({
          reason: `Could not read ${label(name)}: ${shown.stderr.trim()}`,
        });
      }
      // One tab: deeper lines belong to nested sections.
      const pid = /^\tpid = (\d+)$/m.exec(shown.stdout)?.[1];
      return {
        loaded: true,
        running: pid !== undefined || /^\tstate = spawn scheduled$/m.test(shown.stdout),
        pid,
      };
    }),
    bootstrap: (plistPath: string) => run(LAUNCHCTL, ["bootstrap", domain, plistPath]),
    bootout: (name: string) => run(LAUNCHCTL, ["bootout", target(name)]),
    /** A launchd job leads its own process group, so its pid names the group. */
    signalGroup: (pid: string, signal: "0" | "TERM" | "KILL") =>
      run("/bin/kill", ["-s", signal, "--", `-${pid}`]),
  };
});

export const runLaunchdJob = Effect.fn("banneret.jobs.launchd.run")(function* (
  home: JobHome,
  name: string,
  command: ReadonlyArray<string>,
) {
  const manager = yield* launchd(home);
  const { files } = manager;
  const fs = yield* FileSystem.FileSystem;
  const before = yield* manager.state(name);
  if (before.running) return yield* alreadyRunning(name);
  yield* requireCommand(command[0]!);
  // A job whose own process was killed outright stays loaded, and its label with it.
  if (before.loaded) yield* manager.bootout(name);

  const runId = NodeCrypto.randomUUID().slice(0, 8);
  const script = files.file(`${name}.${runId}.sh`);
  const plist = files.file(`${name}.${runId}.plist`);
  // launchd gives each job its own values for these.
  const {
    XPC_FLAGS: _flags,
    XPC_SERVICE_NAME: _service,
    ...environment
  } = yield* HostProcess.Environment;
  const source = jobScript({
    cwd: yield* HostProcess.WorkingDirectory,
    environment,
    logPath: files.logPath(name),
    command,
  });
  const startedAt = DateTime.formatIso(yield* DateTime.now);
  yield* fs.makeDirectory(files.directory, { recursive: true, mode: 0o700 });
  yield* Effect.gen(function* () {
    yield* fs.writeFileString(script, source, { mode: 0o600 });
    yield* fs.writeFileString(
      plist,
      renderJobPlist(manager.label(name), [
        "/bin/sh",
        "-c",
        WRAPPER,
        "banneret-job",
        script,
        files.file(`${name}.${runId}.exit`),
        manager.target(name),
        openFileLimit(),
      ]),
      { mode: 0o600 },
    );
    // launchd refuses a label that is loaded, so two starts of one name cannot both succeed.
    const started = yield* manager.bootstrap(plist);
    if (started.code === 0) return;
    if ((yield* manager.state(name)).running) return yield* alreadyRunning(name);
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

export const listLaunchdJobs = Effect.fn("banneret.jobs.launchd.list")(function* (home: JobHome) {
  const manager = yield* launchd(home);
  const { files } = manager;
  const fs = yield* FileSystem.FileSystem;
  const stored = (yield* fs.exists(files.directory))
    ? yield* fs.readDirectory(files.directory)
    : [];
  // A running job counts without a record, in case its start was cut off before writing one.
  const names = new Set(
    stored.flatMap((entry) =>
      entry.endsWith(".json") || entry.endsWith(".plist") ? [entry.split(".")[0]!] : [],
    ),
  );
  const jobs: Array<Job> = [];
  for (const name of [...names].filter((entry) => JOB_NAME.test(entry)).sort()) {
    const { running } = yield* manager.state(name);
    const record = yield* files.record(name);
    if (!running && record === undefined) continue;
    const state = running
      ? "running"
      : describeExit(
          yield* fs
            .readFileString(files.file(`${name}.${record!.runId}.exit`))
            .pipe(Effect.orElseSucceed(() => "")),
        );
    jobs.push({
      name,
      running,
      state,
      startedAt: record?.startedAt ?? "unknown",
      logPath: files.logPath(name),
    });
  }
  return jobs;
});

export const stopLaunchdJob = Effect.fn("banneret.jobs.launchd.stop")(function* (
  home: JobHome,
  name: string,
) {
  const manager = yield* launchd(home);
  const { files } = manager;
  const fs = yield* FileSystem.FileSystem;
  const { loaded, running, pid } = yield* manager.state(name);
  const record = yield* files.record(name);
  if (!running && record === undefined) {
    return yield* new JobError({ reason: `No job named ${name}.` });
  }
  if (loaded) {
    // `AbandonProcessGroup` makes bootout signal the job's own process only, so the command and
    // what it started are signalled as a group.
    if (pid !== undefined) yield* manager.signalGroup(pid, "TERM");
    const removed = yield* manager.bootout(name);
    const alive = Effect.gen(function* () {
      if (pid !== undefined && (yield* manager.signalGroup(pid, "0")).code === 0) return true;
      return (yield* manager.state(name)).loaded;
    });
    const ended = Effect.fnUntraced(function* (polls: number) {
      for (let poll = 0; poll < polls; poll++) {
        if (!(yield* alive)) return true;
        yield* Effect.sleep(STOP_POLL);
      }
      return !(yield* alive);
    });
    if (!(yield* ended(TERM_POLLS))) {
      if (pid !== undefined) yield* manager.signalGroup(pid, "KILL");
      if (!(yield* ended(KILL_POLLS))) {
        return yield* new JobError({ reason: `Could not stop ${name}: ${removed.stderr.trim()}` });
      }
    }
  }
  if (record !== undefined) {
    yield* files.removeRun(name, record.runId);
    yield* fs.remove(files.file(`${name}.json`), { force: true });
  }
  // A start that was cut off left a plist, and maybe its script, that no record names.
  for (const entry of yield* fs.readDirectory(files.directory)) {
    const [owner, , extension] = entry.split(".");
    if (owner === name && (extension === "plist" || extension === "sh")) {
      yield* fs.remove(files.file(entry), { force: true });
    }
  }
  return running ? ("stopped" as const) : ("forgotten" as const);
});
