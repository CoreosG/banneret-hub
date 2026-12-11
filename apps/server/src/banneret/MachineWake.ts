// Banneret Hub: waking a linked machine that is asleep or off. The person writes a command for a link
// on the machine that holds it (`t3 environment wake`), and the app only ever runs it, when a person
// clicks Wake. Nothing happens until a command is set. Replace this with T3's own wake command once
// the fork has it (pingdotgg/t3code#47307).
import {
  BANNERET_MACHINE_WAKE_WS_METHOD,
  BanneretMachineWakeError,
  type BanneretMachineWakeRequest,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProcessRunner from "../processRunner.ts";
import { retryLockedRename } from "./retryLockedRename.ts";

const COMMAND_TIMEOUT = "2 minutes";
const ANSWER_WAIT_MS = 3 * 60_000;
const POLL_MS = 5_000;

const FileSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decodeFile = Schema.decodeEffect(FileSchema);
const encodeFile = Schema.encodeEffect(FileSchema);

const fileLocation = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  return path.join(config.stateDir, "banneret", "machine-wake.json");
});

/** The command of each linked environment that has one. An unreadable file reads as none. */
export const readWakeCommands = Effect.gen(function* () {
  const file = yield* fileLocation;
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file))) return {} as Readonly<Record<string, string>>;
  return yield* fs.readFileString(file).pipe(Effect.flatMap(decodeFile));
}).pipe(
  Effect.catch((error) =>
    Effect.as(
      Effect.logWarning("Machine wake commands unreadable", error),
      {} as Readonly<Record<string, string>>,
    ),
  ),
);

const lock = Semaphore.makeUnsafe(1);
/** Sets or, with null, removes one link's command. The file is the owner's alone: it may hold a token. */
export const setWakeCommand = Effect.fn("BanneretMachineWake.set")(function* (
  environmentId: EnvironmentId,
  command: string | null,
) {
  yield* lock.withPermits(1)(
    Effect.gen(function* () {
      const file = yield* fileLocation;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { [environmentId]: _old, ...others } = yield* readWakeCommands;
      const next = command === null ? others : { ...others, [environmentId]: command };
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file + ".new", yield* encodeFile(next), { mode: 0o600 });
      yield* retryLockedRename(fs.rename(file + ".new", file));
    }),
  );
});

export interface WakeDeps {
  readonly commands: Effect.Effect<Readonly<Record<string, string>>>;
  /** Every linked environment and whether it answers now. */
  readonly links: Effect.Effect<
    ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly answers: boolean }>
  >;
  /** Runs a command in a shell; false when it failed or took too long. Interrupting it stops it. */
  readonly run: (command: string) => Effect.Effect<boolean>;
}

export const makeMachineWake = (deps: WakeDeps) => {
  // One wake per machine at a time: a second click waits, then finds the machine already up.
  const waking = new Map<EnvironmentId, Semaphore.Semaphore>();

  const list = Effect.gen(function* () {
    const commands = yield* deps.commands;
    // With no command set, no linked machine is even asked.
    if (Object.keys(commands).length === 0) return { machines: [] };
    return {
      machines: (yield* deps.links).flatMap(({ environmentId, answers }) => {
        const command = commands[environmentId];
        return command === undefined ? [] : [{ environmentId, command, answers }];
      }),
    };
  });

  const answers = (environmentId: EnvironmentId) =>
    Effect.map(deps.links, (links) =>
      links.some((link) => link.environmentId === environmentId && link.answers),
    );

  const attempt = Effect.fn("BanneretMachineWake.attempt")(function* (
    environmentId: EnvironmentId,
  ) {
    const command = (yield* deps.commands)[environmentId];
    if (command === undefined)
      return yield* new BanneretMachineWakeError({
        code: "no_command",
        message: "This machine has no wake command.",
      });
    if (yield* answers(environmentId)) return;
    // A command that starts a server can keep running (an ssh session the server holds open), so the
    // machine is asked while it runs, and the command is stopped once the machine answers.
    const finished = yield* Deferred.make<boolean>();
    const running = yield* Effect.forkChild(
      deps.run(command).pipe(Effect.flatMap((ok) => Deferred.succeed(finished, ok))),
    );
    let exited = false;
    yield* Effect.gen(function* () {
      for (let waited = 0; waited < ANSWER_WAIT_MS; waited += POLL_MS) {
        if (yield* answers(environmentId)) return;
        if (exited) {
          yield* Effect.sleep(POLL_MS);
          continue;
        }
        const outcome = yield* Deferred.await(finished).pipe(Effect.timeoutOption(POLL_MS));
        if (Option.isSome(outcome)) {
          if (!outcome.value) return;
          exited = true;
        }
      }
    }).pipe(Effect.ensuring(Fiber.interrupt(running)));
  });

  /** Wakes one machine, then says which machines answer. */
  const wake = (environmentId: EnvironmentId) => {
    const turn = waking.get(environmentId) ?? Semaphore.makeUnsafe(1);
    waking.set(environmentId, turn);
    return turn.withPermits(1)(attempt(environmentId)).pipe(Effect.andThen(list));
  };

  return { list, wake };
};

/** The person's side. A CLI-issued or MCP session never runs a command. */
export const machineWakeRpcHandlers = Effect.fn("BanneretMachineWake.rpcHandlers")(function* (
  personSession: Effect.Effect<boolean>,
) {
  const peerLinks = yield* PeerLinks.PeerLinks;
  const processes = yield* ProcessRunner.ProcessRunner;
  const windows = (yield* HostProcess.Platform) === "win32";
  const context = yield* Effect.context<
    ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
  >();
  const wake = makeMachineWake({
    commands: Effect.provideContext(readWakeCommands, context),
    links: peerLinks.list.pipe(
      Effect.map((links) =>
        links.map((link) => ({
          environmentId: link.environmentId,
          answers: link.status === "reachable",
        })),
      ),
      Effect.orElseSucceed(() => []),
    ),
    // Its output is not sent anywhere: it can hold whatever the command knows.
    run: (command) =>
      processes
        .run({
          command: windows ? "cmd.exe" : "sh",
          args: windows ? [] : ["-c", command],
          ...(windows ? { windowsScript: command } : {}),
          timeout: COMMAND_TIMEOUT,
          outputMode: "truncate",
        })
        .pipe(
          Effect.map((result) => result.code === 0),
          // The error's message names the shell, never the command it was given.
          Effect.catch((error) =>
            Effect.as(Effect.logWarning("Machine wake command failed", error.message), false),
          ),
        ),
  });
  return {
    [BANNERET_MACHINE_WAKE_WS_METHOD]: (input: BanneretMachineWakeRequest) =>
      Effect.flatMap(personSession, (isPerson) =>
        !isPerson
          ? Effect.fail(
              new BanneretMachineWakeError({
                code: "not_person",
                message: "Only a person can wake a machine, from the Hub.",
              }),
            )
          : input.kind === "list"
            ? wake.list
            : wake.wake(input.environmentId),
      ),
  };
});
