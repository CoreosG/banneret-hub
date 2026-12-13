// oxlint-disable effecttsgo/node-builtin-import -- Node implements Ed25519 verification and SHA-256.
// Banneret Hub: the company's signed machine policy. The admin's public key is stored in the join
// record at approval and the relay only carries the document, so it cannot forge one. Separate from
// CapabilitiesSignature.ts, which checks the relay's own key.
import * as NodeCrypto from "node:crypto";

import {
  type BanneretMachinePolicyStatus,
  MachinePolicyDocument,
  MachinePolicyKey,
  machinePolicyKeyRotationMessage,
  MachinePolicyLimits,
  MachinePolicyRefusal,
  machinePolicySignaturePrefix,
  SandboxImageDigest,
  SignedMachinePolicy,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** What a join keeps: the admin's key, the last verified policy, and why the latest was refused. */
export const MachinePolicyRecord = Schema.Struct({
  publicKey: MachinePolicyKey,
  applied: Schema.optionalKey(
    Schema.Struct({
      revision: Schema.Int,
      fingerprint: Schema.String,
      sandboxImages: Schema.optionalKey(Schema.Array(SandboxImageDigest)),
      limits: Schema.optionalKey(MachinePolicyLimits),
    }),
  ),
  refused: Schema.optionalKey(MachinePolicyRefusal),
});
export type MachinePolicyRecord = typeof MachinePolicyRecord.Type;

const isKey = Schema.is(MachinePolicyKey);
const decodeSigned = Schema.decodeUnknownOption(SignedMachinePolicy);
const decodeDocument = Schema.decodeUnknownOption(Schema.fromJsonString(MachinePolicyDocument), {
  onExcessProperty: "error",
});
const decodeAdvertisement = Schema.decodeUnknownOption(
  Schema.Struct({ machinePolicy: Schema.Struct({ fingerprint: Schema.String }) }),
);

const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

const verifies = (publicKey: string, message: Buffer, signature: string) =>
  NodeCrypto.verify(
    null,
    message,
    NodeCrypto.createPublicKey({
      key: Buffer.concat([SPKI_PREFIX, Buffer.from(publicKey, "base64")]),
      format: "der",
      type: "spki",
    }),
    Buffer.from(signature, "base64"),
  );

/**
 * The next admin key a rotation record names, when the stored key signed it for this relay.
 * Never the relay's own key: that one would let the relay sign policy.
 */
function rotatedKey(
  storedKey: string,
  origin: string,
  record: string | undefined,
  relayKey: string | undefined,
) {
  const [next, signature] = record?.split(" ") ?? [];
  if (next === undefined || signature === undefined || !isKey(next) || next === relayKey)
    return undefined;
  const message = Buffer.from(machinePolicyKeyRotationMessage(origin, storedKey, next), "utf8");
  return verifies(storedKey, message, signature) ? next : undefined;
}

/** False for a malformed key, and for the relay's own: that one would let the relay sign policy. */
export const isUsableOfferedKey = (offer: {
  readonly machinePolicyPublicKey?: string | undefined;
  readonly capabilitiesPublicKey?: string | undefined;
}) =>
  offer.machinePolicyPublicKey === undefined ||
  (isKey(offer.machinePolicyPublicKey) &&
    offer.machinePolicyPublicKey !== offer.capabilitiesPublicKey);

/** The record a finished join keeps. Joining again never drops a policy; only Leave does. */
export const joinedPolicy = (
  offeredKey: string | undefined,
  held: MachinePolicyRecord | undefined,
): MachinePolicyRecord | undefined =>
  offeredKey === undefined || offeredKey === held?.publicKey ? held : { publicKey: offeredKey };

/** The fingerprint the relay says is current, from its capabilities; undefined without a policy. */
export const advertisedPolicy = (capabilities: unknown): string | undefined =>
  Option.getOrUndefined(decodeAdvertisement(capabilities))?.machinePolicy.fingerprint;

/**
 * The record after the relay served `body`. A refusal keeps the last applied policy. A policy signed
 * with the next key of a valid rotation record applies, and that key replaces the stored one.
 */
export function receivePolicy(
  record: MachinePolicyRecord,
  origin: string,
  body: unknown,
  relayKey?: string,
): MachinePolicyRecord {
  const refuse = (refused: MachinePolicyRefusal) => ({ ...record, refused });
  const signed = Option.getOrUndefined(decodeSigned(body));
  if (signed === undefined) return refuse("bad_signature");
  const bytes = Buffer.from(signed.document, "base64");
  const message = Buffer.concat([Buffer.from(machinePolicySignaturePrefix(origin), "utf8"), bytes]);
  let { publicKey } = record;
  if (!verifies(publicKey, message, signed.signature)) {
    const next = rotatedKey(publicKey, origin, signed.keyRotation, relayKey);
    if (next === undefined || !verifies(next, message, signed.signature))
      return refuse("bad_signature");
    publicKey = next;
  }
  const document = Option.getOrUndefined(decodeDocument(bytes.toString("utf8")));
  if (document === undefined) return refuse("unsupported");
  const { revision, sandboxImages, limits } = document;
  const fingerprint = `sha256:${NodeCrypto.createHash("sha256").update(bytes).digest("hex")}`;
  const { applied } = record;
  if (
    applied !== undefined &&
    (revision < applied.revision ||
      (revision === applied.revision && fingerprint !== applied.fingerprint))
  )
    return refuse("older_revision");
  return {
    publicKey,
    applied: {
      revision,
      fingerprint,
      ...(sandboxImages && { sandboxImages }),
      ...(limits && { limits }),
    },
  };
}

export const needsFetch = (record: MachinePolicyRecord, advertised: string | undefined) =>
  record.refused !== undefined ||
  (advertised !== undefined && advertised !== record.applied?.fingerprint);

/** Undefined while the company has published nothing to this machine. */
export function policyStatus(
  record: MachinePolicyRecord | undefined,
  advertised: string | undefined,
): BanneretMachinePolicyStatus | undefined {
  if (record === undefined) return undefined;
  const fingerprint = record.applied?.fingerprint;
  const applied = fingerprint === undefined ? {} : { fingerprint };
  if (record.refused) return { state: "refused", refusal: record.refused, ...applied };
  if (needsFetch(record, advertised)) return { state: "outdated", ...applied };
  return fingerprint === undefined ? undefined : { state: "current", fingerprint };
}

/** Why a sandbox on a shared machine may not start from `image`; undefined when it may. */
export function sandboxImageRefusal(
  record: MachinePolicyRecord | undefined,
  advertised: string | undefined,
  image: string,
) {
  if (record === undefined) return undefined;
  if (needsFetch(record, advertised))
    return {
      code: "policy_outdated",
      message: "This machine does not have the company's current machine policy.",
    };
  const pins = record.applied?.sandboxImages;
  return pins === undefined || pins.includes(image)
    ? undefined
    : {
        code: "image_not_pinned",
        message: "The company's machine policy does not pin this image.",
      };
}
