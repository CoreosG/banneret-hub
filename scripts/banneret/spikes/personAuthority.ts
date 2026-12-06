// @effect-diagnostics nodeBuiltinImport:off - spike run by standalone Node processes.
import * as NodeCrypto from "node:crypto";

type Action =
  | { readonly kind: "confirm-device"; readonly sessionId: string }
  | {
      readonly kind: "grant" | "revoke";
      readonly threadId: string;
      readonly linkId: string | null;
    };

export interface ApprovalChallenge {
  readonly audience: string;
  readonly requestId: string;
  readonly expiresAt: number;
  readonly action: Action;
}

function approvalBytes(challenge: ApprovalChallenge) {
  const { action } = challenge;
  return Buffer.from(
    JSON.stringify([
      "banneret-person-approval-v1",
      challenge.audience,
      challenge.requestId,
      challenge.expiresAt,
      action.kind,
      ...(action.kind === "confirm-device" ? [action.sessionId] : [action.threadId, action.linkId]),
    ]),
  );
}

export function signApproval(privateKey: NodeCrypto.KeyObject, challenge: ApprovalChallenge) {
  return NodeCrypto.sign(null, approvalBytes(challenge), privateKey);
}

/** The caller supplies its own pending challenge and a pinned verification key. */
export function verifiesApproval(
  publicKey: NodeCrypto.KeyObject,
  expected: ApprovalChallenge,
  proof: Uint8Array,
  now: number,
) {
  return (
    Number.isSafeInteger(expected.expiresAt) &&
    now < expected.expiresAt &&
    publicKey.type === "public" &&
    publicKey.asymmetricKeyType === "ed25519" &&
    proof.byteLength === 64 &&
    NodeCrypto.verify(null, approvalBytes(expected), publicKey, proof)
  );
}
