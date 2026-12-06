// Banneret Hub: a device paired by a link counts as the person's only after the person confirms it on a
// device that already does. The desktop app's own launch and T3 Connect need no confirmation.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { AuthAccessReadScope, EnvironmentAuthorizationError } from "./auth.ts";
import { AuthSessionId } from "./baseSchemas.ts";

/** One call to read the devices and to confirm one, to stay under the server's RPC type-depth limit. */
export const PERSON_DEVICE_WS_METHOD = "server.banneretPersonDevices" as const;

export class PersonDeviceError extends Schema.TaggedError<PersonDeviceError>()(
  "PersonDeviceError",
  {
    code: Schema.Literals(["not_person", "not_found", "not_confirmable"]),
    message: Schema.String,
  },
) {}

/** Which paired devices count as the person's, so Settings can offer Confirm on the rest. */
export const PersonDeviceStates = Schema.Struct({
  /** This session counts, so it may confirm another. */
  canConfirm: Schema.Boolean,
  /** How many paired devices wait for a confirmation. */
  unconfirmed: Schema.Int,
  /** Names and session ids: only for a session that counts. Any other gets the count alone. */
  devices: Schema.Array(
    Schema.Struct({
      sessionId: AuthSessionId,
      counts: Schema.Boolean,
      /** Paired with a link or T3 Connect and not yet confirmed. */
      confirmable: Schema.Boolean,
      /** The session asking. */
      current: Schema.Boolean,
      /** What the device calls itself, and what it is: shown to the person only. */
      label: Schema.String,
      detail: Schema.String,
    }),
  ),
});
export type PersonDeviceStates = typeof PersonDeviceStates.Type;

/** `confirmed` false takes a confirmation back. Both answer with the devices as they stand after. */
export const PersonDeviceRequest = Schema.Union([
  Schema.Struct({ action: Schema.Literal("list") }),
  Schema.Struct({
    action: Schema.Literal("confirm"),
    sessionId: AuthSessionId,
    confirmed: Schema.Boolean,
  }),
]);
export type PersonDeviceRequest = typeof PersonDeviceRequest.Type;

export const personDeviceRpc = Rpc.make(PERSON_DEVICE_WS_METHOD, {
  payload: PersonDeviceRequest,
  success: PersonDeviceStates,
  error: Schema.Union([EnvironmentAuthorizationError, PersonDeviceError]),
});

/** Reading needs access:read; the handler also asks access:write and a counted device to confirm. */
export const PERSON_DEVICE_RPC_SCOPES = { [PERSON_DEVICE_WS_METHOD]: AuthAccessReadScope } as const;
export const PERSON_DEVICE_RPC_AGGREGATES = { [PERSON_DEVICE_WS_METHOD]: "orchestration" } as const;
