import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import { queryWindowsProcessEnvironments } from "./windowsProcessEnvironment.ts";

it.effect("reads other processes without PowerShell 7's module path", () => {
  const spawned: Array<ChildProcess.CommandOptions> = [];
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      if (command._tag !== "StandardCommand") throw new Error("Expected a standard command");
      spawned.push(command.options);
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.empty,
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return Effect.gen(function* () {
    const runner = yield* ProcessRunner.ProcessRunner;
    yield* queryWindowsProcessEnvironments(
      runner,
      {
        SystemRoot: "C:\\Windows",
        PSModulePath: "C:\\Program Files\\PowerShell\\7\\Modules",
      },
      [1],
      "T3_THREAD_ID",
    );
    assert.deepStrictEqual(
      spawned.map(({ env, extendEnv }) => ({ env, extendEnv })),
      [{ env: { SystemRoot: "C:\\Windows" }, extendEnv: false }],
    );
  }).pipe(
    Effect.provide(
      ProcessRunner.layer.pipe(
        Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
      ),
    ),
  );
});
