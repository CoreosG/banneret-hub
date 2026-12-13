// oxlint-disable effecttsgo/node-builtin-import -- runs the job's own process, and a real job on macOS.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/process";

import { stateDirHash } from "../../process/agentSlices.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { type JobHome, listJobs, runJob, stopJob } from "./Jobs.ts";

const output = (stdout: string, code = 0): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr: code === 0 ? "" : "Bootstrap failed: 5: Input/output error",
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const programArguments = (plist: string) =>
  [
    ...plist
      .slice(plist.indexOf("<array>"))
      .split("</array>")[0]!
      .matchAll(/<string>([^]*?)<\/string>/g),
  ].map((match) =>
    match[1]!.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"),
  );

/** A launchd that remembers which labels are loaded and which process groups are alive. */
const fakeLaunchd = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "banneret-launchd-" });
  yield* fs.writeFileString(path.join(root, "true"), "", { mode: 0o755 });
  /** Loaded job targets and the pid of each; no pid once its process is gone. */
  const loaded = new Map<string, number | undefined>();
  const groups = new Set<number>();
  const plists = new Map<string, string>();
  const calls: Array<string> = [];
  const failing = new Set<string>();
  const ignoresTerm = { value: false };
  const termSent = yield* Deferred.make<void>();
  let nextPid = 500;
  const runner = ProcessRunner.ProcessRunner.of({
    run: ({ command, args }) =>
      Effect.gen(function* () {
        calls.push([path.basename(command), ...args].join(" "));
        if (command === "/bin/kill") {
          const signal = args[1]!;
          const pid = Number(args[3]!.slice(1));
          if (!groups.has(pid)) return output("", 1);
          if (signal === "KILL" || (signal === "TERM" && !ignoresTerm.value)) groups.delete(pid);
          if (signal === "TERM") yield* Deferred.succeed(termSent, undefined);
          return output("");
        }
        const [verb, target] = args as [string, string];
        if (failing.has(verb)) return output("", 5);
        if (verb === "bootstrap") {
          const plist = yield* Effect.orDie(fs.readFileString(args[2]!));
          const label = /<key>Label<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)![1]!;
          const job = `${target}/${label}`;
          if (loaded.has(job)) return output("", 5);
          loaded.set(job, ++nextPid);
          groups.add(nextPid);
          plists.set(job, plist);
          return output("");
        }
        if (verb === "bootout") return output("", loaded.delete(target) ? 0 : 3);
        if (target.split("/").length === 2) return output(`${target} = {\n}\n`);
        if (!loaded.has(target)) return output("", 113);
        const pid = loaded.get(target);
        return output(
          `${target} = {\n\tstate = ${pid ? "running" : "not running"}\n${pid ? `\tpid = ${pid}\n` : ""}\t\tpid = 1\n}\n`,
        );
      }),
  });
  const home = (name: string): JobHome => ({
    baseDir: path.join(root, name),
    stateDir: path.join(root, name, "userdata"),
  });
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>, environment: NodeJS.ProcessEnv = {}) =>
    effect.pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, runner),
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(HostProcess.Environment, { PATH: root, ...environment }),
      Effect.provideService(HostProcess.WorkingDirectory, root),
    );
  const jobsDir = (of: JobHome) => path.join(of.baseDir, "jobs", stateDirHash(of.stateDir));
  /** The process of the job ends by itself; its wrapper removes it from launchd. */
  const end = () => {
    loaded.clear();
    groups.clear();
  };
  return {
    root,
    loaded,
    groups,
    plists,
    calls,
    failing,
    ignoresTerm,
    termSent,
    home,
    jobsDir,
    provide,
    end,
  };
});

it.layer(NodeServices.layer)("jobs on macOS", (it) => {
  const windows = HostProcess.Platform.defaultValue() === "win32";
  // For a test that runs the macOS job script with a real /bin/sh, which Windows does not have.
  const withShell = it.effect.skipIf(windows);
  // Fakes macOS, where the ':' that splits PATH also splits a Windows temp folder at its drive letter.
  const withPosixPath = it.effect.skipIf(windows);

  withShell("starts its own launchd agent that runs the caller's command and records its end", () =>
    Effect.gen(function* () {
      const launchd = yield* fakeLaunchd;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = launchd.home("a");
      const command = [
        "/bin/sh",
        "-c",
        'printf "[%s]" "$@" "$SECRET" "$PWD" "${XPC_SERVICE_NAME-unset}"; exit 7',
        "sh",
        "$HOME <&>",
        "it's two words",
      ];
      yield* launchd.provide(runJob(home, "build", command), {
        SECRET: "s3cret 'quoted' $x",
        XPC_SERVICE_NAME: "the-callers",
      });

      const [[target, plist]] = [...launchd.plists] as [[string, string]];
      assert.match(
        target,
        new RegExp(`^gui/\\d+/[a-z0-9.-]+\\.job\\.${stateDirHash(home.stateDir)}\\.build$`),
      );
      assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
      assert.match(plist, /<key>AbandonProcessGroup<\/key>\s*<true\/>/);
      assert.notInclude(plist, "KeepAlive");
      assert.notInclude(plist, "s3cret");
      assert.notInclude(launchd.calls.join("\n"), "s3cret");

      // Run the job's process as launchd would, with none of the caller's environment. Its last
      // step asks the real launchctl to remove a label that was never loaded.
      const [program, ...args] = programArguments(plist);
      NodeChildProcess.spawnSync(program!, args, { env: {} });
      const directory = launchd.jobsDir(home);
      assert.equal(
        yield* fs.readFileString(path.join(directory, "build.log")),
        `[$HOME <&>][it's two words][s3cret 'quoted' $x][${launchd.root}][unset]`,
      );
      assert.isFalse((yield* fs.readDirectory(directory)).some((file) => file.endsWith(".sh")));
      launchd.end();
      const jobs = yield* launchd.provide(listJobs(home));
      assert.deepEqual(
        jobs.map((job) => `${job.name}: ${job.state}`),
        ["build: exited 7"],
      );
    }),
  );

  withShell("records a command ended by a signal", () =>
    Effect.gen(function* () {
      const launchd = yield* fakeLaunchd;
      const home = launchd.home("a");
      yield* launchd.provide(runJob(home, "build", ["/bin/sh", "-c", "kill -TERM $$"]));
      const [program, ...args] = programArguments([...launchd.plists.values()][0]!);
      NodeChildProcess.spawnSync(program!, args, { env: {} });
      launchd.end();
      const [job] = yield* launchd.provide(listJobs(home));
      assert.equal(job!.state, "exited (SIGTERM)");
    }),
  );

  withPosixPath("lists, stops and forgets by name, per home, leaving only logs", () =>
    Effect.gen(function* () {
      const launchd = yield* fakeLaunchd;
      const fs = yield* FileSystem.FileSystem;
      const [a, b] = [launchd.home("a"), launchd.home("b")];
      const states = (home: JobHome) =>
        launchd
          .provide(listJobs(home))
          .pipe(Effect.map((jobs) => jobs.map((job) => `${job.name}: ${job.state}`)));
      yield* launchd.provide(runJob(a, "build", ["true"]));
      yield* launchd.provide(runJob(b, "build", ["true"]));
      const running = yield* launchd.provide(runJob(a, "build", ["true"])).pipe(Effect.flip);
      assert.include(running.message, "already running");
      assert.deepEqual(yield* states(a), ["build: running"]);

      launchd.calls.length = 0;
      assert.equal(yield* launchd.provide(stopJob(a, "build")), "stopped");
      // bootout alone would leave what the command started running.
      assert.isTrue(launchd.calls.some((call) => call.startsWith("kill -s TERM -- -501")));
      assert.deepEqual([...launchd.groups], [502]);
      assert.deepEqual(yield* states(a), []);
      assert.deepEqual(yield* states(b), ["build: running"]);
      assert.deepEqual(yield* fs.readDirectory(launchd.jobsDir(a)), []);

      launchd.end();
      assert.deepEqual(yield* states(b), ["build: exited (code unknown)"]);
      assert.equal(yield* launchd.provide(stopJob(b, "build")), "forgotten");
      assert.deepEqual(yield* fs.readDirectory(launchd.jobsDir(b)), []);
      const missing = yield* launchd.provide(stopJob(b, "build")).pipe(Effect.flip);
      assert.include(missing.message, "No job named build");
    }),
  );

  withPosixPath("kills a job that ignores SIGTERM", () =>
    Effect.gen(function* () {
      const launchd = yield* fakeLaunchd;
      const home = launchd.home("a");
      yield* launchd.provide(runJob(home, "build", ["true"]));
      launchd.ignoresTerm.value = true;
      const stopping = yield* Effect.forkChild(launchd.provide(stopJob(home, "build")));
      yield* Deferred.await(launchd.termSent);
      yield* TestClock.adjust("30 seconds");
      assert.equal(yield* Fiber.join(stopping), "stopped");
      assert.isTrue(launchd.calls.some((call) => call.startsWith("kill -s KILL -- -501")));
      assert.equal(launchd.groups.size, 0);
    }),
  );

  withPosixPath("replaces a job that stayed loaded after its process was killed", () =>
    Effect.gen(function* () {
      const launchd = yield* fakeLaunchd;
      const home = launchd.home("a");
      yield* launchd.provide(runJob(home, "build", ["true"]));
      for (const target of launchd.loaded.keys()) launchd.loaded.set(target, undefined);
      yield* launchd.provide(runJob(home, "build", ["true"]));
      assert.deepEqual([...launchd.loaded.values()], [502]);
    }),
  );

  it.effect.each(
    (
      [
        { without: "a login session", fails: "print", says: "No launchd login session" },
        { without: "the command", command: "no-such-command", says: "command was not found" },
        { without: "a started job", fails: "bootstrap", says: "Could not start the job" },
      ] as const
    )
      // Only this row needs the fake command found on PATH (see `withPosixPath`).
      .filter((input) => !windows || input.without !== "a started job"),
  )("starts nothing without $without", (input) =>
    Effect.gen(function* () {
      const launchd = yield* fakeLaunchd;
      const fs = yield* FileSystem.FileSystem;
      const home = launchd.home("a");
      if ("fails" in input) launchd.failing.add(input.fails);
      const error = yield* launchd
        .provide(runJob(home, "build", ["command" in input ? input.command : "true"]))
        .pipe(Effect.flip);
      assert.include(error.message, input.says);
      assert.equal(launchd.loaded.size, 0);
      const left = (yield* fs.exists(launchd.jobsDir(home)))
        ? yield* fs.readDirectory(launchd.jobsDir(home))
        : [];
      assert.deepEqual(left, []);
    }),
  );
});

// A real job needs macOS with a login session.
const launchdRuns =
  HostProcess.Platform.defaultValue() === "darwin" &&
  NodeChildProcess.spawnSync("/bin/launchctl", ["print", `gui/${NodeOS.userInfo().uid}`], {
    stdio: "ignore",
  }).status === 0;

it.live.skipIf(!launchdRuns)("a real job runs under launchd and stop ends all it started", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "banneret-job-" });
    const home = { baseDir, stateDir: path.join(baseDir, "userdata") };
    const ready = path.join(baseDir, "ready");
    assert.equal(NodeChildProcess.spawnSync("mkfifo", [ready]).status, 0);
    yield* Effect.addFinalizer(() => Effect.ignore(stopJob(home, "live")));
    const script = 'sleep 300 & echo "$$ $! $(ulimit -n)" >"$1"; wait';
    yield* runJob(home, "live", ["sh", "-c", script, "sh", ready]);
    const [shell, child, openFiles] = (yield* fs.readFileString(ready)).trim().split(" ");
    const pids = [Number(shell), Number(child)];
    // launchd's own default is 256.
    assert.isAbove(Number(openFiles), 256);
    const alive = (pid: number) =>
      NodeChildProcess.spawnSync("kill", ["-0", `${pid}`]).status === 0;

    assert.deepEqual(
      (yield* listJobs(home)).map((job) => job.state),
      ["running"],
    );
    assert.isTrue(pids.every(alive));
    assert.equal(yield* stopJob(home, "live"), "stopped");
    assert.isFalse(pids.some(alive));
    assert.deepEqual(yield* listJobs(home), []);
  }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
);
