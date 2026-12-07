import {
  BanneretRelayError,
  SandboxControlMode,
  type SandboxControlSetting,
  type RunId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { workspacesFilePath } from "../Workspaces.ts";

const decode = Schema.decodeUnknownEffect(SandboxControlMode);
const lock = Semaphore.makeUnsafe(1);
const preferencePath = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(path.dirname(yield* workspacesFilePath), "sandbox-control");
});
const readFailure = () =>
  new BanneretRelayError({ message: "Couldn't read the sandbox control setting." });
const writeFailure = () =>
  new BanneretRelayError({ message: "Couldn't save the sandbox control setting." });
const personRequired = () =>
  new BanneretRelayError({
    code: "not_person",
    message: "Choose the sandbox control mode from a confirmed device.",
  });

const readDefault = Effect.fn("SandboxControl.read")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* preferencePath;
  const value = yield* fs.readFileString(file).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed("inside"),
    ),
    Effect.mapError(readFailure),
  );
  return yield* decode(value).pipe(Effect.mapError(readFailure));
});

// Enter and leave each commit a single setting. A failed write keeps the previous state.
const transition = {
  inside: { inside: "stay", outside: "enter" },
  outside: { inside: "leave", outside: "stay" },
} as const;

export const controlSetting = (person: Effect.Effect<boolean>) =>
  Effect.fn("SandboxControl.setting")(function* (input: typeof SandboxControlSetting.Type) {
    if (input.kind === "read") return yield* readDefault();
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        if (!(yield* person)) return yield* personRequired();
        const current = yield* readDefault();
        if (transition[current][input.control] === "stay") return current;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const file = yield* preferencePath;
        yield* Effect.gen(function* () {
          yield* fs.makeDirectory(path.dirname(file), { recursive: true, mode: 0o700 });
          yield* fs.writeFileString(file + ".new", input.control, { mode: 0o600 });
          yield* fs.rename(file + ".new", file);
        }).pipe(Effect.uninterruptible, Effect.mapError(writeFailure));
        return input.control;
      }),
    );
  });

export const bookingControl = Effect.fn("SandboxControl.booking")(function* (
  choice: typeof SandboxControlMode.Type | undefined,
  person: Effect.Effect<boolean>,
) {
  const current = yield* readDefault();
  if (choice !== undefined && choice !== current && !(yield* person))
    return yield* personRequired();
  return choice ?? current;
});

const isOutsideSandbox = process.env.BANNERET_SANDBOX_CONTROL === "outside";

export const guardSandboxTurnStart = <E>(
  runId: RunId,
  StartError: new (input: { readonly runId: RunId; readonly cause: string }) => E,
): Effect.Effect<void, E> =>
  isOutsideSandbox
    ? Effect.fail(new StartError({ runId, cause: "Outside sandboxes cannot run an agent." }))
    : Effect.void;

export const isSandboxRuntime = !!process.env.BANNERET_SANDBOX_IMAGE;
