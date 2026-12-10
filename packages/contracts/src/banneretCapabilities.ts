import * as Schema from "effect/Schema";

export const CapabilitiesTrust = Schema.Struct({
  memberId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/)),
  capabilitiesPublicKey: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9+/]{43}=$/)),
});
export type CapabilitiesTrust = typeof CapabilitiesTrust.Type;

export const CapabilitiesStamp = Schema.Struct({
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
  etag: Schema.String,
});
export type CapabilitiesStamp = typeof CapabilitiesStamp.Type;

export const CAPABILITIES_PATH = "/relay/v1/capabilities";
export const CAPABILITIES_REVISION = "X-Banneret-Capabilities-Revision";
export const CAPABILITIES_EXPIRES = "X-Banneret-Capabilities-Expires";
export const CAPABILITIES_SIGNATURE = "X-Banneret-Capabilities-Signature";
/** `<next public key> <signature by the pinned key>`, both standard padded base64. */
export const CAPABILITIES_KEY_ROTATION = "X-Banneret-Capabilities-Key-Rotation";
export const CAPABILITIES_TTL_SECONDS = 60;
export const CAPABILITIES_MAX_FUTURE_SECONDS = 90;

/** The UTF-8 bytes a rotation record signs: this relay's key hands over to the next one. */
export function capabilitiesKeyRotationMessage(parts: {
  origin: string;
  publicKey: string;
  nextPublicKey: string;
}): string {
  return [
    "relay/v1/capabilities/key-rotation",
    parts.origin,
    parts.publicKey,
    parts.nextPublicKey,
    "",
  ].join("\n");
}

/** UTF-8 prefix followed by the exact representation bytes, as specified by relay v1. */
export function capabilitiesSignaturePrefix(parts: {
  origin: string;
  device: string;
  memberId: string;
  requestSignature: string;
  ifNoneMatch: string;
  status: number;
  etag: string;
  revision: string;
  expires: string;
}): string {
  return [
    "relay/v1/capabilities/response",
    parts.origin,
    parts.device,
    parts.memberId,
    parts.requestSignature,
    parts.ifNoneMatch,
    parts.status,
    parts.etag,
    parts.revision,
    parts.expires,
    "",
  ].join("\n");
}
