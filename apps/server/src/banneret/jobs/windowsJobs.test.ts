// oxlint-disable effecttsgo/node-builtin-import -- a fake Task Scheduler, and the real runner on Windows.
import * as NodeChildProcess from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";

import { decodeServiceUnit } from "../../cloud/serviceProtocol.ts";
import { stateDirHash } from "../../process/agentSlices.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { type JobHome, listJobs, runJob, stopJob } from "./Jobs.ts";
import {
  encodeJobSpec,
  WINDOWS_JOB_RUNNER,
  WindowsJobChecks,
  windowsCommandLine,
} from "./windowsJobs.ts";

const output = (stdout: string, code = 0): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr: code === 0 ? "" : "ERROR: Access is denied.",
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

/** A Task Scheduler that remembers its tasks and does what the runner script would. */
const fakeScheduler = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "banneret-winjobs-" });
  yield* fs.writeFileString(path.join(root, "tool.exe"), "", { mode: 0o755 });
  const tasks = new Map<string, { state: string; xml: string }>();
  const calls: Array<string> = [];
  const specs: Array<string> = [];
  const killed: Array<NodeJS.ProcessEnv> = [];
  const shells: Array<Pick<ProcessRunner.ProcessRunInput, "env" | "extendEnv">> = [];
  const behaviour = { create: 0, run: "starts" as "starts" | "never" | "cannot-start" };
  // The last two quoted values of the task's arguments are the script and the spec.
  const specPath = (xml: string) =>
    [...xml.matchAll(/"([^"]+)"/g)]
      .map((match) => match[1]!)
      .findLast((value) => value.endsWith(".spec"))!;
  const runner = ProcessRunner.ProcessRunner.of({
    run: ({ command, args, env, extendEnv }) =>
      Effect.gen(function* () {
        const program = command.split("\\").at(-1)!;
        if (program === "powershell.exe") {
          shells.push({ env, extendEnv });
          if (env?.BANNERET_JOB_PREFIX !== undefined) {
            return output(
              [...tasks]
                .filter(([task]) => task.startsWith(env.BANNERET_JOB_PREFIX!))
                .map(([task, { state }]) => `${state}|${task}`)
                .join("\r\n"),
            );
          }
          if (env?.BANNERET_JOB_PID !== undefined) killed.push(env);
          return output("");
        }
        const [verb, , task = ""] = args;
        calls.push(`${verb} ${task}`);
        const existing = tasks.get(task);
        if (verb === "/Create") {
          if (behaviour.create !== 0 || existing) return output("", 1);
          const xml = decodeServiceUnit(yield* fs.readFile(args[4]!));
          tasks.set(task, { state: "3", xml });
        } else if (!existing) {
          return output("", 1);
        } else if (verb === "/Run" && behaviour.run !== "never") {
          const spec = specPath(existing.xml);
          specs.push(yield* fs.readFileString(spec));
          yield* fs.remove(spec);
          const run = spec.slice(0, -"spec".length);
          if (behaviour.run === "starts") {
            existing.state = "4";
            yield* fs.writeFileString(`${run}pid`, "4321");
          } else {
            yield* fs.writeFileString(`${run}exit`, "exited 125\n");
          }
        } else if (verb === "/End") {
          existing.state = "3";
        } else if (verb === "/Delete") {
          tasks.delete(task);
        }
        return output("");
      }).pipe(Effect.orDie),
  });
  const home = (name: string): JobHome => ({
    baseDir: path.join(root, name),
    stateDir: path.join(root, name, "userdata"),
  });
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, runner),
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, {
        PATH: root,
        PATHEXT: ".EXE;.CMD",
        SystemRoot: "C:\\Windows",
        PSModulePath: "C:\\Program Files\\PowerShell\\7\\Modules",
        USERDOMAIN: "PC",
        USERNAME: "dev",
        SECRET: "s3cret value",
        ELECTRON_RUN_AS_NODE: "1",
        "=C:": "C:\\",
      }),
      Effect.provideService(HostProcess.WorkingDirectory, root),
      Effect.provideService(WindowsJobChecks, 1),
    );
  const jobsDir = (of: JobHome) => path.join(of.baseDir, "jobs", stateDirHash(of.stateDir));
  const taskName = (of: JobHome, name: string) =>
    `banneret-job-PC-dev-${stateDirHash(of.stateDir)}-${name}`;
  return { root, tasks, calls, specs, killed, shells, behaviour, home, jobsDir, taskName, provide };
});

it.layer(NodeServices.layer)("jobs on Windows", (it) => {
  it.effect("starts a windowless one-run task and keeps the environment out of it", () =>
    Effect.gen(function* () {
      const scheduler = yield* fakeScheduler;
      const fs = yield* FileSystem.FileSystem;
      const home = scheduler.home("a");
      yield* scheduler.provide(runJob(home, "build", ["tool.exe", "two words", 'say "hi"', ""]));

      const task = scheduler.taskName(home, "build");
      assert.deepEqual(scheduler.calls, [`/Create ${task}`, `/Run ${task}`]);
      const { xml } = scheduler.tasks.get(task)!;
      assert.include(xml, "<Command>C:\\Windows\\System32\\conhost.exe</Command>");
      assert.include(xml, "<Arguments>--headless ");
      assert.include(xml, "<Triggers />");
      assert.include(xml, "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>");
      assert.notInclude(xml, "s3cret");

      const spec = scheduler.specs[0]!;
      assert.include(spec, '{"name":"SECRET","value":"s3cret value"}');
      assert.notInclude(spec, "ELECTRON_RUN_AS_NODE");
      assert.notInclude(spec, '"=C:"');
      assert.include(spec, String.raw`"arguments":"\"two words\" \"say \\\"hi\\\"\" \"\""`);
      // Only the script, the pid and the record stay behind.
      assert.deepEqual(
        (yield* fs.readDirectory(scheduler.jobsDir(home)))
          .map((file) => file.split(".").at(-1))
          .sort(),
        ["json", "pid", "ps1"],
      );

      const again = yield* scheduler.provide(runJob(home, "build", ["tool.exe"])).pipe(Effect.flip);
      assert.include(again.message, "already running");
    }),
  );

  it.effect("runs its own PowerShell without PowerShell 7's module path", () =>
    Effect.gen(function* () {
      const scheduler = yield* fakeScheduler;
      const home = scheduler.home("a");
      yield* scheduler.provide(runJob(home, "build", ["tool.exe"]));
      yield* scheduler.provide(stopJob(home, "build"));

      // Listing the tasks, restricting the folder and killing the process tree.
      assert.isTrue(scheduler.shells.some(({ env }) => env?.BANNERET_JOB_DIR !== undefined));
      assert.isTrue(scheduler.shells.some(({ env }) => env?.BANNERET_JOB_PID !== undefined));
      for (const { env, extendEnv } of scheduler.shells) {
        assert.isFalse(extendEnv);
        assert.notProperty(env, "PSModulePath");
        assert.equal(env?.SECRET, "s3cret value");
      }
      // The job's own command keeps the caller's environment.
      assert.include(scheduler.specs[0]!, '"name":"PSModulePath"');
    }),
  );

  it.effect.each([
    { without: "the command", command: "missing.exe", says: "command was not found" },
    { without: "a created task", create: 1, says: "Could not create the job's task" },
    { without: "a task that runs", run: "never", says: "signed in to Windows" },
    { without: "a command that starts", run: "cannot-start", says: "Could not start the job" },
  ] as const)("leaves no task behind without $without", (input) =>
    Effect.gen(function* () {
      const scheduler = yield* fakeScheduler;
      const fs = yield* FileSystem.FileSystem;
      const home = scheduler.home("a");
      if ("create" in input) scheduler.behaviour.create = input.create;
      if ("run" in input) scheduler.behaviour.run = input.run;
      const error = yield* scheduler
        .provide(runJob(home, "build", ["command" in input ? input.command : "tool.exe"]))
        .pipe(Effect.flip);
      assert.include(error.message, input.says);
      assert.equal(scheduler.tasks.size, 0);
      const left = (yield* fs.exists(scheduler.jobsDir(home)))
        ? yield* fs.readDirectory(scheduler.jobsDir(home))
        : [];
      assert.deepEqual(left, []);
    }),
  );

  it.effect("lists how a job ended and stops or forgets it by name, per home", () =>
    Effect.gen(function* () {
      const scheduler = yield* fakeScheduler;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const [a, b] = [scheduler.home("a"), scheduler.home("b")];
      const states = (home: JobHome) =>
        scheduler
          .provide(listJobs(home))
          .pipe(Effect.map((jobs) => jobs.map((job) => `${job.name}: ${job.state}`)));
      yield* scheduler.provide(runJob(a, "build", ["tool.exe"]));
      yield* scheduler.provide(runJob(b, "build", ["tool.exe"]));
      assert.deepEqual(yield* states(a), ["build: running"]);

      assert.equal(yield* scheduler.provide(stopJob(a, "build")), "stopped");
      assert.equal(scheduler.killed[0]?.BANNERET_JOB_PID, "4321");
      assert.isFalse(scheduler.tasks.has(scheduler.taskName(a, "build")));
      assert.deepEqual(yield* states(a), []);
      assert.deepEqual(yield* states(b), ["build: running"]);

      // The job in `b` ends by itself; its runner records how.
      const pid = (yield* fs.readDirectory(scheduler.jobsDir(b))).find((file) =>
        file.endsWith(".pid"),
      )!;
      yield* fs.writeFileString(
        path.join(scheduler.jobsDir(b), pid.replace(/pid$/, "exit")),
        "exited 7\n",
      );
      assert.deepEqual(yield* states(b), ["build: exited 7"]);
      assert.equal(yield* scheduler.provide(stopJob(b, "build")), "forgotten");
      assert.equal(scheduler.tasks.size, 0);
      assert.lengthOf(scheduler.killed, 1);

      const missing = yield* scheduler.provide(stopJob(b, "build")).pipe(Effect.flip);
      assert.include(missing.message, "No job named build");
    }),
  );
});

it.layer(NodeServices.layer)("the Windows job runner", (it) => {
  it.effect.skipIf(HostProcess.Platform.defaultValue() !== "win32")(
    "gives the command its arguments, folder and environment, and logs how it ended",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const host = yield* HostProcess.Environment;
        const root = yield* fs
          .makeTempDirectoryScoped({ prefix: "banneret runner " })
          .pipe(Effect.flatMap(fs.realPath));
        const file = (name: string) => path.join(root, name);
        const values = ["two words", 'say "hi"', "", "100% & ^done", "C:\\trailing\\"];
        const line = yield* windowsCommandLine(process.execPath, [
          "-e",
          "console.log(JSON.stringify([...process.argv.slice(1), process.env.SECRET, process.cwd()])); process.stderr.write('to stderr'); process.exit(3)",
          "--",
          ...values,
        ]);
        yield* fs.writeFileString(file("log"), "earlier\n");
        yield* fs.writeFileString(file("run.ps1"), WINDOWS_JOB_RUNNER);
        yield* fs.writeFileString(
          file("spec"),
          encodeJobSpec({
            ...line,
            cwd: root,
            environment: [
              { name: "SystemRoot", value: host.SystemRoot! },
              { name: "SECRET", value: "s3cret 'quoted' $x ünï" },
            ],
            logPath: file("log"),
            pidPath: file("pid"),
            exitPath: file("exit"),
          }),
        );
        const ran = NodeChildProcess.spawnSync(
          windowsPowerShellPath(host),
          [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            file("run.ps1"),
            file("spec"),
          ],
          { encoding: "utf8", windowsHide: true },
        );
        assert.equal(ran.status, 0, ran.stderr);
        assert.equal(yield* fs.readFileString(file("exit")), "exited 3\n");
        assert.equal(
          yield* fs.readFileString(file("log")),
          `earlier\n${JSON.stringify([...values, "s3cret 'quoted' $x ünï", root])}\nto stderr`,
        );
        assert.match(yield* fs.readFileString(file("pid")), /^\d+$/);
        assert.isFalse(yield* fs.exists(file("spec")));
      }),
  );
});
