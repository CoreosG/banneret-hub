// oxlint-disable effecttsgo/node-builtin-import -- verify a root-controlled Ed25519 host record.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import packageJson from "../../../package.json" with { type: "json" };

const domain = "banneret-outside/attended/v1\n";
const trustFields = {
  host: Schema.NonEmptyString,
  relayOrigin: Schema.NonEmptyString,
  runId: Schema.String.check(Schema.isPattern(/^pool-host-[a-f0-9]{32}$/)),
};
const Trust = Schema.Struct({ ...trustFields, hostPublicKey: Schema.NonEmptyString });
const Proof = Schema.Struct({
  ...trustFields,
  test: Schema.Literal("outside-no-seat"),
  result: Schema.Literal("passed"),
  hubVersion: Schema.NonEmptyString,
  bookingId: Schema.NonEmptyString,
  sandboxMachineId: Schema.NonEmptyString,
  at: Schema.NonEmptyString,
});
const isProof = Schema.is(Proof);
const isTrust = Schema.is(Trust);
const isEnvelope = Schema.is(Schema.Struct({ payload: Schema.String, signature: Schema.String }));

export function verifyOutsideProof(envelope: unknown, trust: unknown, version: string) {
  if (!isEnvelope(envelope) || !isTrust(trust)) return undefined;
  try {
    const body: unknown = JSON.parse(envelope.payload);
    if (
      !isProof(body) ||
      body.host !== trust.host ||
      body.relayOrigin !== trust.relayOrigin ||
      body.runId !== trust.runId ||
      body.hubVersion !== version ||
      !Number.isFinite(Date.parse(body.at))
    )
      return undefined;
    const raw = Buffer.from(trust.hostPublicKey, "base64");
    const signature = Buffer.from(envelope.signature, "base64");
    if (
      raw.length !== 32 ||
      signature.length !== 64 ||
      raw.toString("base64") !== trust.hostPublicKey ||
      signature.toString("base64") !== envelope.signature
    )
      return undefined;
    const key = NodeCrypto.createPublicKey({
      key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]),
      format: "der",
      type: "spki",
    });
    return NodeCrypto.verify(null, Buffer.from(domain + envelope.payload), key, signature)
      ? body
      : undefined;
  } catch {
    return undefined;
  }
}

async function assertRootControlledPath(path: string) {
  const stat = await NodeFSP.lstat(path);
  if (stat.uid !== 0 || (stat.mode & 0o022) !== 0 || stat.isSymbolicLink())
    throw new Error("Outside proof paths must be controlled by root");
  const writable = await NodeFSP.access(path, NodeFS.constants.W_OK).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "EACCES" && error.code !== "EPERM") throw error;
      return false;
    },
  );
  if (writable) throw new Error("The Hub account can write to an outside proof path");
}

async function readRootJson(path: string) {
  if (!NodePath.isAbsolute(path) || NodePath.resolve(path) !== path)
    throw new Error("Use an absolute proof path");
  await assertRootControlledPath(path);
  for (let dir = NodePath.dirname(path); ; dir = NodePath.dirname(dir)) {
    await assertRootControlledPath(dir);
    if (dir === NodePath.dirname(dir)) break;
  }
  const file = await NodeFSP.open(
    path,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== 0 || info.size > 4096 || (info.mode & 0o022) !== 0)
      throw new Error("Invalid outside proof file");
    return JSON.parse(await file.readFile("utf8")) as unknown;
  } finally {
    await file.close();
  }
}

export const outsideChatProof = Effect.fn("SandboxOutsideChat.proof")(function* () {
  const { BANNERET_OUTSIDE_CHAT, BANNERET_OUTSIDE_CHAT_PROOF, BANNERET_OUTSIDE_CHAT_TRUST } =
    process.env;
  const uid = process.getuid?.();
  if (
    BANNERET_OUTSIDE_CHAT !== "on" ||
    !BANNERET_OUTSIDE_CHAT_PROOF ||
    !BANNERET_OUTSIDE_CHAT_TRUST ||
    uid === undefined ||
    uid === 0 ||
    uid !== process.geteuid?.()
  )
    return undefined;
  return yield* Effect.tryPromise({
    try: async () =>
      verifyOutsideProof(
        await readRootJson(BANNERET_OUTSIDE_CHAT_PROOF),
        await readRootJson(BANNERET_OUTSIDE_CHAT_TRUST),
        packageJson.version,
      ),
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));
});

export const outsideChatEnabled = () => outsideChatProof().pipe(Effect.map(Boolean));
export const outsideCheckOperation = '{"kind":"check"}';
