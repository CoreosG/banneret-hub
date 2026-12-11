import {
  BanneretRelayError,
  SandboxControlMode,
  type SandboxControlSetting,
  type RunId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { workspacesFilePath } from "../Workspaces.ts";
import { retryLockedRename } from "../retryLockedRename.ts";

const decode = Schema.decodeUnknownEffect(SandboxControlMode);
const decodeCompanyDefault = Schema.decodeUnknownOption(
  Schema.Struct({
    pool: Schema.Struct({
      sandboxes: Schema.Struct({ default_control: SandboxControlMode }),
    }),
  }),
);

/**
 * The company's default for the signed caller, from its capabilities. Without a readable one it is
 * inside; a company opts into outside.
 */
export const companyControl = (capabilities: unknown): typeof SandboxControlMode.Type =>
  Option.match(decodeCompanyDefault(capabilities), {
    onNone: () => "inside",
    onSome: ({ pool }) => pool.sandboxes.default_control,
  });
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

/** The mode this machine's person saved, if they saved one. */
const readSaved = Effect.fn("SandboxControl.read")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* preferencePath;
  const value = yield* fs.readFileString(file).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
    Effect.mapError(readFailure),
  );
  if (value === undefined) return undefined;
  return yield* decode(value).pipe(Effect.mapError(readFailure));
});

export const controlSetting = <R>(
  person: Effect.Effect<boolean>,
  companyDefault: (relayOrigin: string) => Effect.Effect<typeof SandboxControlMode.Type, never, R>,
) =>
  Effect.fn("SandboxControl.setting")(function* (input: typeof SandboxControlSetting.Type) {
    if (input.kind === "read") {
      const saved = yield* readSaved();
      if (saved) return saved;
      // Without a company there is no policy to read, and sandboxes keep their sign-ins.
      return input.relayOrigin === undefined ? "inside" : yield* companyDefault(input.relayOrigin);
    }
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        if (!(yield* person)) return yield* personRequired();
        if ((yield* readSaved()) === input.control) return input.control;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const file = yield* preferencePath;
        // A failed write keeps the previous setting.
        yield* Effect.gen(function* () {
          yield* fs.makeDirectory(path.dirname(file), { recursive: true, mode: 0o700 });
          yield* fs.writeFileString(file + ".new", input.control, { mode: 0o600 });
          yield* retryLockedRename(fs.rename(file + ".new", file));
        }).pipe(Effect.uninterruptible, Effect.mapError(writeFailure));
        return input.control;
      }),
    );
  });

/** This booking's choice, else the person's saved mode. Undefined leaves it to the company. */
export const bookingControl = Effect.fn("SandboxControl.booking")(function* (
  choice: typeof SandboxControlMode.Type | undefined,
  person: Effect.Effect<boolean>,
) {
  if (choice === undefined) return yield* readSaved();
  if (!(yield* person)) return yield* personRequired();
  return choice;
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
