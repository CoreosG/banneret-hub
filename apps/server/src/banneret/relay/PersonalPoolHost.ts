// oxlint-disable effecttsgo/node-builtin-import -- POSIX ownership and atomic credential writes for the Linux host kit.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { BanneretRelayError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { keyFromSeed } from "./RelaySigning.ts";

export const personalPoolRegistrationPath = "/relay/v1/pool/hosts/personal/register";

const id = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/));
const credential = Schema.Struct({
  hostId: id,
  machineId: id,
  personId: id,
  token: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
});
type Credential = typeof credential.Type;
const decodeCredential = Schema.decodeUnknownOption(credential);

const failed = () => new BanneretRelayError({ message: "Personal host registration failed." });

async function privateDirectory(path: string, uid: number, recursive = false) {
  await NodeFSP.mkdir(path, { mode: 0o700, recursive }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const stat = await NodeFSP.lstat(path);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0) throw failed();
}

async function writeCredential(path: string, data: Credential, origin: string, key: Buffer) {
  const temp = path + "." + NodeCrypto.randomBytes(12).toString("hex");
  const file = await NodeFSP.open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(
        JSON.stringify({
          host: data.hostId,
          machineId: data.machineId,
          person: data.personId,
          token: data.token,
          key: key.toString("base64"),
          origin,
        }),
      );
      await file.sync();
    } finally {
      await file.close();
    }
    await NodeFSP.rename(temp, path);
  } finally {
    await NodeFSP.rm(temp, { force: true });
  }
}

export const registerPersonalPoolHost = Effect.fn("BanneretEnrolment.registerPersonalPoolHost")(
  function* <E>(
    origin: string,
    personId: string,
    request: (publicKey: string) => Effect.Effect<unknown, E>,
  ) {
    const uid = process.getuid?.();
    if ((yield* HostProcess.Platform) !== "linux" || !uid || uid !== process.geteuid?.()) {
      return yield* new BanneretRelayError({ message: "Use the owner's Linux account." });
    }
    const base = NodePath.join(NodeOS.userInfo().homedir, ".local", "state", "banneret-pool");
    const directory = NodePath.join(
      base,
      NodeCrypto.createHash("sha256").update(origin).digest("hex").slice(0, 16),
    );
    yield* Effect.tryPromise({
      try: async () => {
        await privateDirectory(base, uid, true);
        await privateDirectory(directory, uid);
      },
      catch: failed,
    });
    const key = NodeCrypto.randomBytes(32);
    const response = yield* request(keyFromSeed(key).publicKey).pipe(Effect.mapError(failed));
    const decoded = decodeCredential(response);
    if (decoded._tag === "None" || decoded.value.personId !== personId) return yield* failed();
    const data = decoded.value;
    yield* Effect.tryPromise({
      try: () => writeCredential(NodePath.join(directory, "credential.json"), data, origin, key),
      catch: failed,
    }).pipe(Effect.uninterruptible);
    return { hostId: data.hostId };
  },
);
