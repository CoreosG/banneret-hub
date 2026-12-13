// oxlint-disable effecttsgo/node-builtin-import -- fake systemd binaries, and real units where systemd runs.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { ChildProcessSpawner } from "effect/process";

import { agentSliceMemoryLimits, stateDirHash } from "../../process/agentSlices.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { jobCommand } from "./jobCli.ts";
import { CgroupRoot, type JobHome, JobSlices, listJobs, runJob, stopJob } from "./Jobs.ts";

const output = (stdout: string, code = 0): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr: code === 0 ? "" : "Failed to connect to bus",
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const MANAGER_CGROUP = "/user.slice/user-1000.slice/user@1000.service";

/** A user manager that remembers which units run. */
const fakeSystemd = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "banneret-jobs-" });
  for (const name of ["systemctl", "systemd-run", "true"]) {
    yield* fs.writeFileString(path.join(root, name), "", { mode: 0o755 });
  }
  const cgroupRoot = path.join(root, "cgroup");
  const managerCgroup = path.join(cgroupRoot, MANAGER_CGROUP);
  yield* fs.makeDirectory(managerCgroup, { recursive: true });
  const controllersFile = path.join(managerCgroup, "cgroup.controllers");
  yield* fs.writeFileString(controllersFile, "cpuset cpu io memory pids\n");
  const setControllers = (controllers: string) =>
    fs.writeFileString(controllersFile, `${controllers}\n`);
  const units = new Set<string>();
  const calls: Array<ReadonlyArray<string>> = [];
  const failing = new Set<string>();
  const interrupted = new Set<string>();
  const runner = ProcessRunner.ProcessRunner.of({
    run: ({ command, args }) =>
      Effect.suspend(() => {
        const program = path.basename(command);
        calls.push([program, ...args]);
        const verb = program === "systemd-run" ? program : args[1]!;
        if (interrupted.has(verb)) return Effect.interrupt;
        return Effect.succeed(reply(verb, args));
      }),
  });
  const reply = (verb: string, args: ReadonlyArray<string>): ProcessRunner.ProcessRunOutput => {
    if (failing.has(verb) && !args.includes("--property=Version")) return output("", 1);
    if (failing.has("probe") && args.includes("--property=Version")) return output("", 1);
    if (verb === "systemd-run") {
      units.add(args.find((arg) => arg.startsWith("--unit="))!.slice("--unit=".length));
    }
    if (verb === "stop") units.delete(args[2]!);
    if (args.includes("--property=ControlGroup")) return output(`${MANAGER_CGROUP}\n`);
    if (verb === "show") {
      return output(`ActiveState=${units.has(args[2]!) ? "active" : "inactive"}\n`);
    }
    if (verb === "list-units") {
      const prefix = args.at(-1)!.replace("*.service", "");
      return output(
        [...units]
          .filter((unit) => unit.startsWith(prefix))
          .map((unit) => `${unit} loaded active running job`)
          .join("\n"),
      );
    }
    return output("");
  };
  const home = (name: string): JobHome => ({
    baseDir: path.join(root, name),
    stateDir: path.join(root, name, "userdata"),
  });
  const provide = <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    environment: NodeJS.ProcessEnv = { XDG_RUNTIME_DIR: "/run/user/1000" },
    platform: NodeJS.Platform = "linux",
  ) =>
    effect.pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, runner),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.provideService(HostProcess.Environment, { PATH: root, ...environment }),
      Effect.provideService(HostProcess.WorkingDirectory, root),
      Effect.provideService(CgroupRoot, cgroupRoot),
    );
  const jobsDir = (of: JobHome) => path.join(of.baseDir, "jobs", stateDirHash(of.stateDir));
  return { root, units, calls, failing, interrupted, setControllers, home, jobsDir, provide };
});

it.layer(NodeServices.layer)("jobs", (it) => {
  const windows = HostProcess.Platform.defaultValue() === "win32";
  // For a test that runs the Linux job script with a real /bin/sh, which Windows does not have.
  const withShell = it.effect.skipIf(windows);
  // Fakes Linux, where the ':' that splits PATH also splits a Windows temp folder at its drive letter.
  const withPosixPath = it.effect.skipIf(windows);

  withShell("starts its own unit under the agents' limits and keeps the caller's values", () =>
    Effect.gen(function* () {
      const systemd = yield* fakeSystemd;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = systemd.home("a");
      const command = [
        "/bin/sh",
        "-c",
        'printf "[%s]" "$@" "$SECRET" "$PWD"',
        "sh",
        "--help",
        "$HOME %h",
        "it's two words",
        "",
      ];
      yield* systemd.provide(runJob(home, "build", command), {
        XDG_RUNTIME_DIR: "/run/user/1000",
        SECRET: "s3cret 'quoted' $x",
        "BASH_FUNC_x%%": "() { :; }",
        UID: "1000",
        OPTIND: "not a number",
        ELECTRON_RUN_AS_NODE: "1",
        MEMORY_PRESSURE_WATCH: "/sys/fs/cgroup/caller/memory.pressure",
        MEMORY_PRESSURE_WRITE: "c29tZQ==",
      });

      const limits = systemd.calls.findIndex((call) => call.includes("app-t3code-agents.slice"));
      const start = systemd.calls.findIndex((call) => call[0] === "systemd-run");
      assert.isTrue(limits >= 0 && limits < start);
      assert.isTrue(systemd.calls[limits]!.some((arg) => /^MemoryMax=\d+$/.test(arg)));
      const hash = stateDirHash(home.stateDir);
      assert.includeMembers(
        [...systemd.calls[start]!],
        [
          "--user",
          "--collect",
          `--unit=banneret-job-${hash}-build.service`,
          "--slice=app-t3code-agents.slice",
        ],
      );
      assert.notInclude(systemd.calls[start]!.join(" "), "s3cret");

      // Run the script as systemd would, with none of the caller's environment.
      const directory = systemd.jobsDir(home);
      const script = (yield* fs.readDirectory(directory)).find(
        (file) => file.startsWith("build.") && file.endsWith(".sh"),
      )!;
      assert.notMatch(
        yield* fs.readFileString(path.join(directory, script)),
        /^export (OPTIND|ELECTRON_RUN_AS_NODE|MEMORY_PRESSURE_WATCH|MEMORY_PRESSURE_WRITE|UID)=/m,
      );
      const ran = NodeChildProcess.spawnSync("/bin/sh", [`./${script}`], {
        cwd: directory,
        env: {},
        encoding: "utf8",
      });
      assert.equal(ran.status, 0, ran.stderr);
      assert.equal(
        yield* fs.readFileString(path.join(directory, "build.log")),
        `[--help][$HOME %h][it's two words][][s3cret 'quoted' $x][${systemd.root}]`,
      );
      assert.isFalse(yield* fs.exists(path.join(directory, script)));
    }),
  );

  it.effect.each(["linux", "darwin", "win32"] as const)("refuses a bad name on %s", (platform) =>
    Effect.gen(function* () {
      const systemd = yield* fakeSystemd;
      for (const name of ["Build", "my job", "a/b", "-a", "", "a".repeat(33)]) {
        const error = yield* systemd
          .provide(runJob(systemd.home("a"), name, ["true"]), undefined, platform)
          .pipe(Effect.flip);
        assert.include(error.message, "1 to 32 characters");
      }
      assert.lengthOf(systemd.calls, 0);
    }),
  );

  it.effect.each(
    (
      [
        {
          without: "Linux, macOS or Windows",
          platform: "freebsd",
          says: "only available on Linux, macOS and Windows",
          onWindows: true,
        },
        {
          without: "XDG_RUNTIME_DIR",
          environment: {},
          says: "XDG_RUNTIME_DIR is not set",
          onWindows: true,
        },
        {
          without: "a reachable manager",
          fails: "probe",
          says: "No systemd user manager",
          onWindows: true,
        },
        {
          without: "the memory controller",
          controllers: "cpu io pids",
          says: "no memory controller",
        },
        {
          without: "the command on PATH",
          command: "no-such-command",
          says: "command was not found",
        },
        { without: "the command at its path", command: "./missing", says: "command was not found" },
        { without: "a memory limit", fails: "set-property", says: "memory limit" },
        { without: "a started unit", fails: "systemd-run", says: "Could not start the job" },
      ] as const
    )
      // Windows runs only the rows that fail before PATH is searched (see `withPosixPath`).
      .filter((input) => !windows || "onWindows" in input),
  )("starts nothing without $without", (input) =>
    Effect.gen(function* () {
      const systemd = yield* fakeSystemd;
      const fs = yield* FileSystem.FileSystem;
      const home = systemd.home("a");
      if ("fails" in input) systemd.failing.add(input.fails);
      if ("controllers" in input) yield* systemd.setControllers(input.controllers);
      const error = yield* systemd
        .provide(
          runJob(home, "build", ["command" in input ? input.command : "true"]),
          "environment" in input ? input.environment : undefined,
          "platform" in input ? input.platform : "linux",
        )
        .pipe(Effect.flip);
      assert.include(error.message, input.says);
      assert.equal(systemd.units.size, 0);
      // Unless systemd itself fails, nothing is changed in it.
      if (!("fails" in input)) {
        assert.isFalse(
          systemd.calls.some((call) => call[0] === "systemd-run" || call[2] === "set-property"),
        );
      }
      const left = (yield* fs.exists(systemd.jobsDir(home)))
        ? yield* fs.readDirectory(systemd.jobsDir(home))
        : [];
      assert.deepEqual(
        left.filter((file) => file !== ".exit.sh"),
        [],
      );
    }),
  );

  withPosixPath("leaves no copy of the environment behind when a start is interrupted", () =>
    Effect.gen(function* () {
      const systemd = yield* fakeSystemd;
      const fs = yield* FileSystem.FileSystem;
      const home = systemd.home("a");
      systemd.interrupted.add("systemd-run");
      const exit = yield* systemd.provide(runJob(home, "build", ["true"])).pipe(Effect.exit);
      assert.isTrue(Exit.hasInterrupts(exit));
      assert.deepEqual(yield* fs.readDirectory(systemd.jobsDir(home)), [".exit.sh"]);
    }),
  );

  withPosixPath("lists how a job ended and stops or forgets it by name, per home", () =>
    Effect.gen(function* () {
      const systemd = yield* fakeSystemd;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const [a, b] = [systemd.home("a"), systemd.home("b")];
      const states = (home: JobHome) =>
        systemd
          .provide(listJobs(home))
          .pipe(Effect.map((jobs) => jobs.map((job) => `${job.name}: ${job.state}`)));
      yield* systemd.provide(runJob(a, "build", ["true"]));
      yield* systemd.provide(runJob(b, "build", ["true"]));
      const running = yield* systemd.provide(runJob(a, "build", ["true"])).pipe(Effect.flip);
      assert.include(running.message, "already running");
      assert.deepEqual(yield* states(a), ["build: running"]);

      assert.equal(yield* systemd.provide(stopJob(a, "build")), "stopped");
      assert.deepEqual(yield* states(a), []);
      assert.deepEqual(yield* states(b), ["build: running"]);

      // The job in `b` ends by itself; systemd records how.
      systemd.units.clear();
      assert.deepEqual(yield* states(b), ["build: exited (code unknown)"]);
      const record = (yield* fs.readDirectory(systemd.jobsDir(b))).find(
        (file) => file.endsWith(".sh") && file.startsWith("build."),
      )!;
      const exitFile = path.join(systemd.jobsDir(b), record.replace(/sh$/, "exit"));
      yield* fs.writeFileString(exitFile, "exited 7\n");
      assert.deepEqual(yield* states(b), ["build: exited 7"]);
      yield* fs.writeFileString(exitFile, "killed TERM\n");
      assert.deepEqual(yield* states(b), ["build: exited (SIGTERM)"]);
      assert.equal(yield* systemd.provide(stopJob(b, "build")), "forgotten");

      const missing = yield* systemd.provide(stopJob(b, "build")).pipe(Effect.flip);
      assert.include(missing.message, "No job named build");
    }),
  );
});

// Jobs need a user manager that can enforce their memory limit.
const systemdRuns =
  HostProcess.Platform.defaultValue() === "linux" &&
  NodeChildProcess.spawnSync("systemd-run", ["--user", "--scope", "--quiet", "--collect", "true"])
    .status === 0 &&
  NodeFS.readFileSync(
    `/sys/fs/cgroup${NodeChildProcess.spawnSync(
      "systemctl",
      ["--user", "show", "--property=ControlGroup", "--value"],
      { encoding: "utf8" },
    ).stdout.trim()}/cgroup.controllers`,
    "utf8",
  )
    .split(/\s+/)
    .includes("memory");

const systemctl = (...args: Array<string>) =>
  NodeChildProcess.spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });
const show = (name: string, property: string) =>
  systemctl("show", name, `--property=${property}`, "--value").stdout.trim();

/** A home and a slice tree of its own, shaped like the real one: live agents are never touched. */
const liveJob = Effect.fnUntraced(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs
    .makeTempDirectoryScoped({ prefix: "banneret-job-" })
    .pipe(Effect.flatMap(fs.realPath));
  const hash = stateDirHash(path.join(baseDir, "userdata"));
  const root = `bjtest${hash}`;
  const slices = { jobs: `${root}-agents.slice`, parent: `${root}.slice` };
  const unit = `banneret-job-${hash}-${name}.service`;
  const directory = path.join(baseDir, "jobs", hash);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      systemctl("stop", unit);
      systemctl("stop", slices.parent);
      systemctl("revert", slices.jobs, slices.parent);
    }),
  );
  const fifo = (file: string) => {
    const created = path.join(baseDir, file);
    assert.equal(NodeChildProcess.spawnSync("mkfifo", [created]).status, 0);
    return created;
  };
  /** Runs `banneret job …` on this home and returns what it printed. */
  const cli = (subcommand: string, ...args: Array<string>) =>
    Command.runWith(jobCommand, { version: "0.0.0" })([
      subcommand,
      "--base-dir",
      baseDir,
      ...args,
    ]).pipe(
      Effect.andThen(TestConsole.logLines),
      Effect.map((lines) => lines.join("\n")),
      Effect.provideService(JobSlices, slices),
      Effect.provideService(HostProcess.Environment, {
        ...process.env,
        JOB_TEST_VALUE: "kept $x",
      }),
      Effect.provide(
        Layer.mergeAll(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
          Layer.fresh(TestConsole.layer),
        ),
      ),
    );
  const logPath = path.join(directory, `${name}.log`);
  return { hash, root, slices, unit, directory, logPath, fifo, cli };
});

const liveLayer = Layer.mergeAll(NodeServices.layer, NetService.layer);

it.live.skipIf(!systemdRuns)(
  "a `banneret job run` job keeps running when the agent slice is stopped",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const job = yield* liveJob("survivor");
      const agentSlice = `${job.root}-agents-${job.hash}.slice`;
      const cgroup = (pid: number | string) => NodeFS.readFileSync(`/proc/${pid}/cgroup`, "utf8");

      // Stands in for an agent: a scope in the slice the next server start stops.
      const agent = NodeChildProcess.spawn(
        "systemd-run",
        [
          "--user",
          "--scope",
          "--quiet",
          "--collect",
          `--slice=${agentSlice}`,
          "sh",
          "-c",
          "echo up; exec sleep 300",
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      const agentExit = new Promise((resolve) => agent.once("exit", resolve));
      yield* Effect.addFinalizer(() => Effect.sync(() => agent.kill("SIGKILL")));
      yield* Effect.promise(() => new Promise((resolve) => agent.stdout!.once("data", resolve)));
      assert.include(cgroup(agent.pid!), agentSlice);

      const ready = job.fifo("ready");
      const started = yield* job.cli(
        "run",
        "survivor",
        "--",
        "sh",
        "-c",
        'echo "$1 $JOB_TEST_VALUE"; echo ready >"$2"; exec sleep 300',
        "sh",
        "literal $HOME %h",
        ready,
      );
      assert.include(started, `Log: ${job.logPath}`);
      yield* fs.readFileString(ready);

      const pid = show(job.unit, "MainPID");
      assert.include(cgroup(pid), `/${job.slices.jobs}/${job.unit}`);
      assert.equal(show(job.unit, "Slice"), job.slices.jobs);
      // The limit is on the slice, the parent of the job's own cgroup. The kernel rounds to pages.
      const sliceCgroup = path.dirname(cgroup(pid).trim().replace(/^0::/, ""));
      const enforced = Number(
        yield* fs.readFileString(path.join("/sys/fs/cgroup", sliceCgroup, "memory.max")),
      );
      assert.closeTo(enforced, agentSliceMemoryLimits(NodeOS.totalmem(), true).max, 65_536);
      assert.equal(yield* fs.readFileString(job.logPath), "literal $HOME %h kept $x\n");

      assert.equal(systemctl("stop", agentSlice).status, 0);
      yield* Effect.promise(() => agentExit);
      assert.equal(show(job.unit, "ActiveState"), "active");
      assert.equal(show(job.unit, "MainPID"), pid);

      yield* job.cli("stop", "survivor");
      assert.equal(show(job.unit, "LoadState"), "not-found");
    }).pipe(Effect.provide(liveLayer)),
);

it.live.skipIf(!systemdRuns)("`banneret job list` shows the code a job exited with", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const job = yield* liveJob("failer");
    const release = job.fifo("release");
    yield* job.cli("run", "failer", "--", "sh", "-c", 'read x <"$1"; exit 3', "sh", release);

    // Resolves once systemd has recorded how the job ended.
    let watcher: NodeFS.FSWatcher | undefined;
    yield* Effect.addFinalizer(() => Effect.sync(() => watcher?.close()));
    const recorded = new Promise<void>((resolve) => {
      const check = () => {
        const done = NodeFS.readdirSync(job.directory).some(
          (file) =>
            file.endsWith(".exit") &&
            NodeFS.readFileSync(path.join(job.directory, file), "utf8").endsWith("\n"),
        );
        if (done) resolve();
      };
      watcher = NodeFS.watch(job.directory, check);
      check();
    });
    yield* fs.writeFileString(release, "go\n");
    yield* Effect.promise(() => recorded);
    // Returns when the unit has finished stopping.
    systemctl("stop", job.unit);

    const listed = yield* job.cli("list");
    assert.include(listed, "failer · exited 3 · ");
    assert.include(listed, job.logPath);
  }).pipe(Effect.provide(liveLayer)),
);
