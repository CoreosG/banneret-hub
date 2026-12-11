import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";

import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as KeepAwake from "./KeepAwake.ts";

describe("KeepAwake.holdWhileWanted", () => {
  it.effect("keeps one hold across a gap shorter than the grace and releases after it", () =>
    Effect.gen(function* () {
      const wanted = yield* Queue.unbounded<boolean>();
      const transitions = yield* Queue.unbounded<"held" | "released">();
      const hold = Effect.acquireRelease(Queue.offer(transitions, "held"), () =>
        Queue.offer(transitions, "released"),
      ).pipe(Effect.andThen(Effect.never), Effect.scoped);
      yield* KeepAwake.holdWhileWanted(Stream.fromQueue(wanted), hold, "60 seconds").pipe(
        Effect.forkScoped,
      );

      yield* Queue.offer(wanted, true);
      expect(yield* Queue.take(transitions)).toBe("held");

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(wanted, true);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.size(transitions)).toBe(0);

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.take(transitions)).toBe("released");
      expect(yield* Queue.size(transitions)).toBe(0);
    }),
  );
});

it.effect("holds a Windows machine awake without PowerShell 7's module path", () =>
  Effect.gen(function* () {
    const spawned = yield* Deferred.make<ChildProcess.CommandOptions>();
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (command._tag !== "StandardCommand") return yield* Effect.die("not a standard command");
        yield* Deferred.succeed(spawned, command.options);
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.never,
          exitStatus: Effect.never,
          isRunning: Effect.succeed(true),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.never,
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
    );
    yield* Layer.build(
      KeepAwake.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ServerSettings.layerTest({ keepAwakeWhileAgentsWork: true }),
            Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
              latestApplicationSequence: Effect.succeed(0),
              streamApplicationEvents: () => Stream.never,
            }),
            // The only query asks whether a run is active.
            Layer.succeed(SqlClient.SqlClient, (() =>
              Effect.succeed([{ active: 1 }])) as unknown as SqlClient.SqlClient),
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
            FileSystem.layerNoop({}),
          ),
        ),
      ),
    ).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, {
        SystemRoot: "C:\\Windows",
        PSModulePath: "C:\\Program Files\\PowerShell\\7\\Modules",
      }),
    );

    const options = yield* Deferred.await(spawned);
    expect(options.env).toEqual({ SystemRoot: "C:\\Windows" });
    expect(options.extendEnv).toBe(false);
  }),
);
