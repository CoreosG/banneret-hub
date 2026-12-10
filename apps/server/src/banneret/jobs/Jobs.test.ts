// @effect-diagnostics nodeBuiltinImport:off -- fake systemd binaries, and real units where systemd runs.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { ChildProcessSpawner } from "effect/process";

import { stateDirHash } from "../../process/agentSlices.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { jobCommand } from "./jobCli.ts";
import { type JobHome, JobSlices, listJobs, runJob, stopJob } from "./Jobs.ts";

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

/** A user manager that remembers which units run. */
const fakeSystemd = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "banneret-jobs-" });
  for (const name of ["systemctl", "systemd-run"]) {
    yield* fs.writeFileString(path.join(root, name), "", { mode: 0o755 });
  }
  const units = new Set<string>();
  const calls: Array<ReadonlyArray<string>> = [];
  const failing = new Set<string>();
  const runner = ProcessRunner.ProcessRunner.of({
    run: ({ command, args }) =>
      Effect.sync(() => {
        const program = path.basename(command);
        calls.push([program, ...args]);
        const verb = program === "systemd-run" ? program : args[1]!;
        if (failing.has(verb) && !args.includes("--property=Version")) return output("", 1);
        if (failing.has("probe") && args.includes("--property=Version")) return output("", 1);
        if (verb === "systemd-run") {
          units.add(args.find((arg) => arg.startsWith("--unit="))!.slice("--unit=".length));
        }
        if (verb === "stop") units.delete(args[2]!);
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
      }),
  });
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
    );
  const jobsDir = (of: JobHome) => path.join(of.baseDir, "jobs", stateDirHash(of.stateDir));
  return { root, units, calls, failing, home, jobsDir, provide };
});

it.layer(NodeServices.layer)("jobs", (it) => {
  it.effect("starts its own unit under the agents' limits and keeps the caller's values", () =>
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

  it.effect.each([
    { without: "Linux", platform: "darwin", says: "only available on Linux" },
    { without: "XDG_RUNTIME_DIR", environment: {}, says: "XDG_RUNTIME_DIR is not set" },
    { without: "a reachable manager", fails: "probe", says: "No systemd user manager" },
    { without: "a memory limit", fails: "set-property", says: "memory limit" },
    { without: "a started unit", fails: "systemd-run", says: "Could not start the job" },
  ] as const)("starts nothing without $without", (input) =>
    Effect.gen(function* () {
      const systemd = yield* fakeSystemd;
      const fs = yield* FileSystem.FileSystem;
      const home = systemd.home("a");
      if ("fails" in input) systemd.failing.add(input.fails);
      const error = yield* systemd
        .provide(
          runJob(home, "build", ["true"]),
          "environment" in input ? input.environment : undefined,
          "platform" in input ? input.platform : "linux",
        )
        .pipe(Effect.flip);
      assert.include(error.message, input.says);
      assert.equal(systemd.units.size, 0);
      const left = (yield* fs.exists(systemd.jobsDir(home)))
        ? yield* fs.readDirectory(systemd.jobsDir(home))
        : [];
      assert.deepEqual(
        left.filter((file) => file !== ".exit.sh"),
        [],
      );
    }),
  );

  it.effect("lists how a job ended and stops or forgets it by name, per home", () =>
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

const systemdRuns =
  HostProcess.Platform.defaultValue() === "linux" &&
  NodeChildProcess.spawnSync("systemd-run", ["--user", "--scope", "--quiet", "--collect", "true"])
    .status === 0;

it.live.skipIf(!systemdRuns)(
  "a `banneret job run` job keeps running when the agent slice is stopped",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs
        .makeTempDirectoryScoped({ prefix: "banneret-job-" })
        .pipe(Effect.flatMap(fs.realPath));
      const hash = stateDirHash(path.join(baseDir, "userdata"));
      // A slice tree of its own, shaped like the real one: live agents are never touched.
      const root = `bjtest${hash}`;
      const slices = { jobs: `${root}-agents.slice`, parent: `${root}.slice` };
      const agentSlice = `${root}-agents-${hash}.slice`;
      const unit = `banneret-job-${hash}-survivor.service`;
      const systemctl = (...args: Array<string>) =>
        NodeChildProcess.spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });
      const show = (name: string, property: string) =>
        systemctl("show", name, `--property=${property}`, "--value").stdout.trim();
      const cgroup = (pid: number | string) => NodeFS.readFileSync(`/proc/${pid}/cgroup`, "utf8");
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          systemctl("stop", unit);
          systemctl("stop", slices.parent);
          systemctl("revert", slices.jobs, slices.parent);
        }),
      );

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

      const ready = path.join(baseDir, "ready");
      assert.equal(NodeChildProcess.spawnSync("mkfifo", [ready]).status, 0);
      const cli = (args: ReadonlyArray<string>) =>
        Command.runWith(jobCommand, { version: "0.0.0" })(args).pipe(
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
      yield* cli([
        "run",
        "survivor",
        "--base-dir",
        baseDir,
        "--",
        "sh",
        "-c",
        'echo "$1 $JOB_TEST_VALUE"; echo ready >"$2"; exec sleep 300',
        "sh",
        "literal $HOME %h",
        ready,
      ]);
      yield* fs.readFileString(ready);

      const pid = show(unit, "MainPID");
      assert.include(cgroup(pid), `/${slices.jobs}/${unit}`);
      assert.equal(show(unit, "Slice"), slices.jobs);
      assert.match(show(slices.jobs, "MemoryMax"), /^\d+$/);
      assert.equal(
        yield* fs.readFileString(path.join(baseDir, "jobs", hash, "survivor.log")),
        "literal $HOME %h kept $x\n",
      );

      assert.equal(systemctl("stop", agentSlice).status, 0);
      yield* Effect.promise(() => agentExit);
      assert.equal(show(unit, "ActiveState"), "active");
      assert.equal(show(unit, "MainPID"), pid);

      yield* cli(["stop", "survivor", "--base-dir", baseDir]);
      assert.equal(show(unit, "LoadState"), "not-found");
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NetService.layer))),
);
