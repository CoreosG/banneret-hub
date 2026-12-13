// oxlint-disable effecttsgo/node-builtin-import -- Node implements Ed25519 signing.
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "@effect/vitest";
import {
  CAPABILITIES_EXPIRES,
  CAPABILITIES_KEY_ROTATION,
  CAPABILITIES_REVISION,
  CAPABILITIES_SIGNATURE,
  capabilitiesKeyRotationMessage,
  capabilitiesSignaturePrefix,
} from "@t3tools/contracts";

import { verifyCapabilitiesResponse } from "./CapabilitiesSignature.ts";

const ORIGIN = "https://relay.example";
const NOW_MS = 1_800_000_000_000;

const newKey = () => {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
  return {
    privateKey,
    publicKey: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
  };
};
type Key = ReturnType<typeof newKey>;

const pinned = newKey();
const next = newKey();
const stranger = newKey();

const sign = (key: Key, message: Buffer) =>
  NodeCrypto.sign(null, message, key.privateKey).toString("base64");

/** A rotation record naming `to`, signed by `by` for `origin`. */
const record = (to: Key, by: Key = pinned, origin = ORIGIN) =>
  `${to.publicKey} ${sign(
    by,
    Buffer.from(
      capabilitiesKeyRotationMessage({
        origin,
        publicKey: pinned.publicKey,
        nextPublicKey: to.publicKey,
      }),
    ),
  )}`;

const verify = (signer: Key, rotation?: string) => {
  const bytes = Buffer.from("{}");
  const parts = {
    origin: ORIGIN,
    device: "m_1",
    memberId: "p_1",
    requestSignature: "request",
    ifNoneMatch: "",
    status: 200,
    etag: '"c-1"',
    revision: "2",
    expires: String(NOW_MS / 1000 + 60),
  };
  return verifyCapabilitiesResponse({
    ...parts,
    trust: { memberId: parts.memberId, capabilitiesPublicKey: pinned.publicKey },
    previous: undefined,
    response: new Response(bytes, {
      status: 200,
      headers: {
        etag: parts.etag,
        [CAPABILITIES_REVISION]: parts.revision,
        [CAPABILITIES_EXPIRES]: parts.expires,
        [CAPABILITIES_SIGNATURE]: sign(
          signer,
          Buffer.concat([Buffer.from(capabilitiesSignaturePrefix(parts)), bytes]),
        ),
        ...(rotation !== undefined && { [CAPABILITIES_KEY_ROTATION]: rotation }),
      },
    }),
    bytes,
    nowMs: NOW_MS,
  });
};

const stamp = { revision: 2, etag: '"c-1"' };

describe("capabilities key rotation", () => {
  it("moves to the next key when the pinned key signed it over and it signed the answer", () => {
    expect(verify(next, record(next))).toEqual({ stamp, nextPublicKey: next.publicKey });
  });

  it("keeps the pinned key while the relay still signs with it", () => {
    expect(verify(pinned)).toEqual({ stamp });
    expect(verify(pinned, record(next))).toEqual({ stamp });
  });

  it.each([
    ["no record", undefined],
    ["a record signed by the next key itself", record(next, next)],
    ["a record signed by another key", record(next, stranger)],
    ["a record made for another relay", record(next, pinned, "https://other.example")],
    ["a record naming a key that did not sign the answer", record(stranger)],
    ["a swapped next key", `${next.publicKey} ${record(stranger).split(" ")[1]}`],
    ["a malformed record", next.publicKey],
  ])("refuses an answer from a new key with %s", (_, rotation) => {
    expect(verify(next, rotation)).toBeUndefined();
  });
});
