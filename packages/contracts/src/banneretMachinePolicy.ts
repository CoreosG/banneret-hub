import * as Schema from "effect/Schema";

import { ProviderDriverKind } from "./providerInstance.ts";

/** The company's signed machine policy, as docs/banneret/relay-v1/README.md specifies it. */
export const MACHINE_POLICY_PATH = "/relay/v1/machine-policy";

/** The signature covers these UTF-8 bytes followed by the exact document bytes. */
export const machinePolicySignaturePrefix = (origin: string) =>
  `relay/v1/machine-policy\n${origin}\n`;

/** Standard base64 of the company admin's raw 32-byte Ed25519 public key. */
export const MachinePolicyKey = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9+/]{43}=$/));

export const SandboxImageDigest = Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/));

/** What the admin's current key signs to hand over to the next one. */
export const machinePolicyKeyRotationMessage = (origin: string, key: string, nextKey: string) =>
  `relay/v1/machine-policy/key-rotation\n${origin}\n${key}\n${nextKey}\n`;

/**
 * The managed-policy keys a company may set for its own workspace, named as in T3 Code's managed
 * policy. Only keys the Hub can enforce per workspace. None limits the permission mode.
 */
export const MachinePolicyLimits = Schema.Struct({
  /** `false`: no `worktreeLayout` command of a project in this workspace runs. */
  worktreeLayoutCommands: Schema.optionalKey(Schema.Boolean),
  providers: Schema.optionalKey(
    /** The only drivers that run turns in this workspace. */
    Schema.Struct({ allowedDrivers: Schema.NonEmptyArray(ProviderDriverKind) }),
  ),
});
export type MachinePolicyLimits = typeof MachinePolicyLimits.Type;

/** The signed content. A key this build does not know refuses the whole document. */
export const MachinePolicyDocument = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  /** Only goes up, so a relay cannot bring an older policy back. */
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
  /** The only images a sandbox on a shared machine may start from. Absent: no pins. */
  sandboxImages: Schema.optionalKey(Schema.NonEmptyArray(SandboxImageDigest)),
  limits: Schema.optionalKey(MachinePolicyLimits),
});
export type MachinePolicyDocument = typeof MachinePolicyDocument.Type;

export const SignedMachinePolicy = Schema.Struct({
  /** Standard base64 of the document's UTF-8 JSON bytes. */
  document: Schema.String,
  signature: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9+/]{86}==$/)),
  /** The next admin key, a space, and the previous key's signature. Read only after a rotation. */
  keyRotation: Schema.optionalKey(Schema.String),
});
export type SignedMachinePolicy = typeof SignedMachinePolicy.Type;

export const MachinePolicyRefusal = Schema.Literals([
  "bad_signature",
  "unsupported",
  "older_revision",
]);
export type MachinePolicyRefusal = typeof MachinePolicyRefusal.Type;

/** Where this machine stands against its company's policy. */
export const BanneretMachinePolicyStatus = Schema.Struct({
  /**
   * `outdated`: the relay publishes a policy this machine has not applied. `refused`: the last one
   * served failed verification, so the company's features are off on this machine.
   */
  state: Schema.Literals(["current", "outdated", "refused"]),
  /** The fingerprint of the applied policy. */
  fingerprint: Schema.optionalKey(Schema.String),
  refusal: Schema.optionalKey(MachinePolicyRefusal),
});
export type BanneretMachinePolicyStatus = typeof BanneretMachinePolicyStatus.Type;
