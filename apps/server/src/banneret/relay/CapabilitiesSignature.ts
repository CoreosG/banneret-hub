// @effect-diagnostics nodeBuiltinImport:off - Node implements Ed25519 verification.
import * as NodeCrypto from "node:crypto";

import {
  CAPABILITIES_EXPIRES,
  CAPABILITIES_MAX_FUTURE_SECONDS,
  CAPABILITIES_REVISION,
  CAPABILITIES_SIGNATURE,
  capabilitiesSignaturePrefix,
  type CapabilitiesStamp,
  type CapabilitiesTrust,
} from "@t3tools/contracts";

const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function verifyCapabilitiesResponse(input: {
  trust: CapabilitiesTrust;
  previous: CapabilitiesStamp | undefined;
  origin: string;
  device: string;
  requestSignature: string;
  ifNoneMatch: string;
  response: Response;
  bytes: Uint8Array;
  nowMs: number;
}): CapabilitiesStamp | undefined {
  const { trust, previous, response, bytes } = input;
  const etag = response.headers.get("etag") ?? "";
  const revision = response.headers.get(CAPABILITIES_REVISION) ?? "";
  const expires = response.headers.get(CAPABILITIES_EXPIRES) ?? "";
  const signature = response.headers.get(CAPABILITIES_SIGNATURE) ?? "";
  const sequence = Number(revision);
  const expiryMs = Number(expires) * 1000;
  if (
    !/^"[\x21\x23-\x7e]{1,128}"$/.test(etag) ||
    !/^[1-9]\d{0,15}$/.test(revision) ||
    !Number.isSafeInteger(sequence) ||
    !/^[1-9]\d{0,11}$/.test(expires) ||
    expiryMs <= input.nowMs ||
    expiryMs > input.nowMs + CAPABILITIES_MAX_FUTURE_SECONDS * 1000 ||
    !/^[A-Za-z0-9+/]{86}==$/.test(signature)
  ) {
    return;
  }
  if (
    previous &&
    (sequence < previous.revision || (sequence === previous.revision && etag !== previous.etag))
  )
    return;

  if (response.status === 304) {
    if (
      previous?.revision !== sequence ||
      previous.etag !== etag ||
      input.ifNoneMatch !== etag ||
      bytes.length !== 0
    )
      return;
  } else if (response.status !== 200) {
    return;
  }

  const prefix = capabilitiesSignaturePrefix({
    ...input,
    memberId: trust.memberId,
    status: response.status,
    etag,
    revision,
    expires,
  });
  const raw = Buffer.from(trust.capabilitiesPublicKey, "base64");
  if (raw.length !== 32) return;
  const key = NodeCrypto.createPublicKey({
    key: Buffer.concat([SPKI_PREFIX, raw]),
    format: "der",
    type: "spki",
  });
  return NodeCrypto.verify(
    null,
    Buffer.concat([Buffer.from(prefix, "utf8"), bytes]),
    key,
    Buffer.from(signature, "base64"),
  )
    ? { revision: sequence, etag }
    : undefined;
}
