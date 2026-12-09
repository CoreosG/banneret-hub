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
  additional: Schema.optionalKey(Schema.Literal(true)),
});
const Done = Schema.Struct({
  kind: Schema.Literal("confirmed"),
  at: Schema.Int,
  fingerprint: Schema.String,
});
const PersonDeviceRecord = Schema.Struct({
  confirmed: Schema.Array(Schema.String),
  first: Schema.NullOr(Schema.Union([Pending, Done])),
  applied: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  denied: Schema.optionalKey(Schema.Array(Schema.String)),
  revision: Schema.optionalKey(Schema.String),
});
export type PersonDeviceRecord = typeof PersonDeviceRecord.Type;
type State = PersonDeviceRecord;
export type FirstDeviceChallenge = typeof Pending.Type;

export const openDeviceChallenge = (challenge: State["first"] | undefined, now: number) =>
  challenge?.kind === "pending" && challenge.expiresAt > now ? challenge : undefined;

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Union([PersonDeviceRecord, Schema.Array(Schema.String)])),
);
const encode = Schema.encodeSync(Schema.fromJsonString(PersonDeviceRecord));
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

function appendAudit(path: string, entry: object) {
  const { O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK, O_WRONLY } = NodeFS.constants;
  const fd = NodeFS.openSync(path, O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK | O_WRONLY, 0o600);
  try {
    if (!NodeFS.fstatSync(fd).isFile()) throw new Error("The device audit is not a file.");
    NodeFS.appendFileSync(fd, JSON.stringify(entry) + "\n");
    NodeFS.fsyncSync(fd);
  } finally {
    NodeFS.closeSync(fd);
  }
}

export const auditPairingRemoval = Effect.fn("BanneretPersonDevices.auditRemoval")(function* (
  sessionId: string,
  at: number,
  reason: "expiry" | "manual",
) {
  const { stateDir } = yield* ServerConfig;
  const fingerprint = NodeCrypto.createHash("sha256").update(sessionId).digest("hex").slice(0, 12);
  const entry = { event: "unused-pairing-removed", at, fingerprint, reason };
  yield* Effect.logInfo("Removed an unused device pairing", entry);
  yield* Effect.try({
    try: () =>
      appendAudit(NodePath.join(stateDir, "banneret", "pairing-cleanup-audit.jsonl"), entry),
    catch: failure,
  }).pipe(Effect.ignore({ log: true }));
});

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
        (release) =>
          Effect.tryPromise({ try: () => release(), catch: failure }).pipe(Effect.ignore),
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
              // Record the authorization before publishing it. A failed append leaves the code pending.
              if (record.first?.kind === "pending" && next.first?.kind === "confirmed") {
                const { at, fingerprint } = next.first;
                appendAudit(NodePath.join(NodePath.dirname(file), "first-device-audit.jsonl"), {
                  event: "first-device-confirmation-authorized",
                  at,
                  fingerprint,
                });
              }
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
