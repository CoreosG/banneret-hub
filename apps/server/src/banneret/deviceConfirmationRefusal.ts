import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { HttpClientResponse } from "effect/http";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";

const deviceUnconfirmed = "device_unconfirmed" as const;
const isDeviceUnconfirmed = Schema.is(Schema.Struct({ code: Schema.Literal(deviceUnconfirmed) }));

export const localMachineLabel = Effect.gen(function* () {
  const environment = yield* Effect.serviceOption(ServerEnvironment);
  if (Option.isSome(environment)) {
    const descriptor = yield* environment.value.getDescriptor.pipe(
      Effect.asSome,
      Effect.catchCause(() => Effect.succeedNone),
    );
    if (Option.isSome(descriptor)) return descriptor.value.label;
  }
  return (yield* HostProcess.Hostname) || "this machine";
});

export const deviceConfirmationRefusal = (machine: string) => ({
  code: deviceUnconfirmed,
  message: `Only a confirmed device can perform this action on ${machine}. On that machine, confirm the calling device in Settings → Sharing & access → Paired devices to confirm.`,
});

export const unconfirmedPeer = (machine: string) =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: deviceConfirmationRefusal(machine).message,
  });

export const isDeviceConfirmationResponse = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.map(isDeviceUnconfirmed),
    Effect.orElseSucceed(() => false),
  );
