// Banneret Hub: the server decides which paired devices count as the person’s.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { AuthAccessReadScope, EnvironmentAuthorizationError } from "./auth.ts";
import { AuthSessionId, EnvironmentId } from "./baseSchemas.ts";

/** One call to read the devices and to confirm one, to stay under the server's RPC type-depth limit. */
export const PERSON_DEVICE_WS_METHOD = "server.banneretPersonDevices" as const;
export const FIRST_DEVICE_CHANGES_WS_METHOD = "server.banneretFirstDeviceChanges" as const;

/** Domain and environment are chosen by the client, never by the challenge sender. */
export const personDeviceIdentityUrl = (environmentId: EnvironmentId, sessionId: AuthSessionId) =>
  `https://owner-device.invalid/${encodeURIComponent(environmentId)}/${encodeURIComponent(sessionId)}`;

export const OwnerConfirmation = Schema.Struct({
  origin: EnvironmentId,
  host: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  identity: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  confirmed: Schema.Boolean,
  at: Schema.Int,
});
export type OwnerConfirmation = typeof OwnerConfirmation.Type;

export const SignedOwnerConfirmation = Schema.Struct({
  payload: Schema.String.check(Schema.isMaxLength(2048)),
  signature: Schema.String.check(Schema.isMaxLength(4096)),
  signer: Schema.Literals(["device", "shell"]),
});
export type SignedOwnerConfirmation = typeof SignedOwnerConfirmation.Type;

export const ownerConfirmationUrl = (payload: string) =>
  `https://owner-confirmation.invalid/${encodeURIComponent(payload)}`;

export async function makeOwnerDecision(
  change: Omit<OwnerConfirmation, "at">,
  sign: (url: string) => Promise<string | undefined>,
): Promise<SignedOwnerConfirmation | undefined> {
  // oxlint-disable-next-line effecttsgo/global-date -- web and mobile call this outside an Effect runtime.
  const payload = JSON.stringify({ ...change, at: Date.now() });
  const signature = await sign(ownerConfirmationUrl(payload));
  return signature ? { payload, signature, signer: "device" } : undefined;
}

export class PersonDeviceError extends Schema.TaggedError<PersonDeviceError>()(
  "PersonDeviceError",
  {
    code: Schema.Literals([
      "not_person",
      "not_found",
      "not_confirmable",
      "last_counting_device",
      "withdrawn",
      "unavailable",
    ]),
    message: Schema.String,
  },
) {}

/** Which paired devices count as the person's, so Settings can offer Confirm on the rest. */
export const PersonDeviceStates = Schema.Struct({
  /** This session counts, so it may confirm another. */
  canConfirm: Schema.Boolean,
  confirmFrom: Schema.optionalKey(Schema.String),
  firstDeviceAvailable: Schema.Boolean,
  firstDeviceCode: Schema.NullOr(Schema.String),
  identityChallenge: Schema.optionalKey(AuthSessionId),
  confirmationHost: Schema.optionalKey(Schema.String),
  shellKey: Schema.optionalKey(Schema.String),
  shellAuthorization: Schema.optionalKey(SignedOwnerConfirmation),
  /** How many paired devices wait for a confirmation. */
  unconfirmed: Schema.Int,
  /** Unconfirmed, inactive for seven days, and removable by this caller. */
  unused: Schema.Int,
  /** Names and session ids: only for a session that counts. Any other gets the count alone. */
  devices: Schema.Array(
    Schema.Struct({
      sessionId: AuthSessionId,
      counts: Schema.Boolean,
      /** Paired with a link or T3 Connect and not yet confirmed. */
      confirmable: Schema.Boolean,
      linkedDevice: Schema.optionalKey(Schema.Literals(["ownership", "organization"])),
      /** The session asking. */
      current: Schema.Boolean,
      /** What the device calls itself, and what it is: shown to the person only. */
      label: Schema.String,
      detail: Schema.String,
      lastSeen: Schema.optionalKey(Schema.Int),
      desktopDuplicate: Schema.optionalKey(Schema.Literal(true)),
      confirmedOn: Schema.optionalKey(Schema.String),
      confirmationIdentity: Schema.optionalKey(Schema.String),
      pairingKey: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type PersonDeviceStates = typeof PersonDeviceStates.Type;

/** `confirmed` false takes a confirmation back. Both answer with the devices as they stand after. */
export const PersonDeviceRequest = Schema.Union([
  Schema.Struct({ action: Schema.Literal("list") }),
  Schema.Struct({ action: Schema.Literal("remove-unused") }),
  Schema.Struct({ action: Schema.Literal("remove-duplicates") }),
  Schema.Struct({
    action: Schema.Literal("identify"),
    proof: Schema.String.check(Schema.isMaxLength(4096)),
  }),
  Schema.Struct({
    action: Schema.Literal("confirm"),
    sessionId: AuthSessionId,
    confirmed: Schema.Boolean,
    decision: Schema.optionalKey(SignedOwnerConfirmation),
  }),
  Schema.Struct({
    action: Schema.Literal("apply-confirmation"),
    decision: SignedOwnerConfirmation,
  }),
]);
export type PersonDeviceRequest = typeof PersonDeviceRequest.Type;

export const personDeviceRpc = Rpc.make(PERSON_DEVICE_WS_METHOD, {
  payload: PersonDeviceRequest,
  success: PersonDeviceStates,
  error: Schema.Union([EnvironmentAuthorizationError, PersonDeviceError]),
});

/** Reading needs access:read; the handler also asks access:write and a counted device to confirm. */
export const firstDeviceChangesRpc = Rpc.make(FIRST_DEVICE_CHANGES_WS_METHOD, {
  payload: Schema.Struct({}),
  success: Schema.Struct({
    firstDeviceAvailable: Schema.Boolean,
    confirmedAt: Schema.NullOr(Schema.Int),
    confirmationRevision: Schema.optionalKey(Schema.String),
    challenge: Schema.NullOr(Schema.String),
    /** Present while the subscribing device needs confirming before it opens company work. */
    unconfirmed: Schema.optionalKey(Schema.Literal(true)),
  }),
  error: Schema.Union([EnvironmentAuthorizationError, PersonDeviceError]),
  stream: true,
});
export const PERSON_DEVICE_RPC_SCOPES = {
  [PERSON_DEVICE_WS_METHOD]: AuthAccessReadScope,
  [FIRST_DEVICE_CHANGES_WS_METHOD]: AuthAccessReadScope,
} as const;
export const PERSON_DEVICE_RPC_AGGREGATES = {
  [PERSON_DEVICE_WS_METHOD]: "orchestration",
  [FIRST_DEVICE_CHANGES_WS_METHOD]: "orchestration",
} as const;
