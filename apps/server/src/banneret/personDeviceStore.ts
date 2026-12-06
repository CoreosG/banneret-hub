// @effect-diagnostics nodeBuiltinImport:off - the CLI and server share one atomic confirmation file.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { PersonDeviceError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { lock } from "proper-lockfile";
import { ServerConfig } from "../config.ts";

export const FIRST_DEVICE_MAX_ATTEMPTS = 5;

const Pending = Schema.Struct({
  kind: Schema.Literal("pending"),
  id: Schema.String,
  sessionId: Schema.String,
  code: Schema.String.check(Schema.isPattern(/^\d{6}$/)),
  expiresAt: Schema.Int,
  failures: Schema.Int,
});
const Done = Schema.Struct({
  kind: Schema.Literal("confirmed"),
  at: Schema.Int,
  fingerprint: Schema.String,
});
const State = Schema.Struct({
  confirmed: Schema.Array(Schema.String),
  first: Schema.NullOr(Schema.Union([Pending, Done])),
});
type State = typeof State.Type;
export type FirstDeviceChallenge = typeof Pending.Type;

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Union([State, Schema.Array(Schema.String)])),
);
const encode = Schema.encodeSync(Schema.fromJsonString(State));
const fileAt = (stateDir: string) => NodePath.join(stateDir, "banneret", "confirmed-devices.json");
const failure = () =>
  new PersonDeviceError({
    code: "unavailable",
    message: "Device confirmation state is unavailable.",
  });

function read(file: string): State {
  let text: string;
  try {
    text = NodeFS.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { confirmed: [], first: null };
    throw error;
  }
  const state = decode(text);
  // Existing confirmed devices keep their authority when the first-device record is added.
  return "confirmed" in state ? state : { confirmed: state, first: null };
}

export function readPersonDevicesAt(stateDir: string) {
  try {
    return read(fileAt(stateDir));
  } catch {
    return null;
  }
}

export const readPersonDevices = Effect.map(ServerConfig, ({ stateDir }) =>
  readPersonDevicesAt(stateDir),
);

export const updatePersonDevices = <A, E, R>(
  update: (state: State) => Effect.Effect<{ next?: State; value: A }, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const file = fileAt((yield* ServerConfig).stateDir);
      yield* Effect.try({
        try: () => NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true, mode: 0o700 }),
        catch: failure,
      });
      yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () => lock(file, { realpath: false, retries: { retries: 5, minTimeout: 100 } }),
          catch: failure,
        }),
        (release) => Effect.tryPromise({ try: () => release(), catch: failure }).pipe(Effect.ignore),
      );
      const record = yield* Effect.try({ try: () => read(file), catch: failure });
      const { next, value } = yield* update(record);
      if (next)
        yield* Effect.try({
          try: () => {
            const temporary = `${file}.${NodeCrypto.randomUUID()}.new`;
            try {
              NodeFS.writeFileSync(temporary, encode(next) + "\n", {
                mode: 0o600,
                flag: "wx",
                flush: true,
              });
              NodeFS.renameSync(temporary, file);
            } finally {
              NodeFS.rmSync(temporary, { force: true });
            }
          },
          catch: failure,
        });
      return value;
    }),
  );
