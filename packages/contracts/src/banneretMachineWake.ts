// Banneret Hub: waking a linked machine that is asleep or off, with the command its link has here.
// The command is written on that machine's terminal (`t3 environment wake`); no call sets it.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { AuthOrchestrationOperateScope, EnvironmentAuthorizationError } from "./auth.ts";
import { EnvironmentId } from "./baseSchemas.ts";

/** One call for the list and the wake, to stay under the server's RPC type-depth limit. */
export const BANNERET_MACHINE_WAKE_WS_METHOD = "server.banneretMachineWake" as const;

export const BanneretMachineWakeRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("list") }),
  /** Runs the link's command, then waits a few minutes for the machine to answer. */
  Schema.Struct({ kind: Schema.Literal("wake"), environmentId: EnvironmentId }),
]);
export type BanneretMachineWakeRequest = typeof BanneretMachineWakeRequest.Type;

export const BanneretWakeableMachine = Schema.Struct({
  environmentId: EnvironmentId,
  command: Schema.String,
  /** Whether it answers now; after a wake, whether the wake worked. */
  answers: Schema.Boolean,
});
export type BanneretWakeableMachine = typeof BanneretWakeableMachine.Type;

export const BanneretMachineWakeResult = Schema.Struct({
  /** The linked machines that have a wake command. Empty until someone sets one. */
  machines: Schema.Array(BanneretWakeableMachine),
});
export type BanneretMachineWakeResult = typeof BanneretMachineWakeResult.Type;

export class BanneretMachineWakeError extends Schema.TaggedError<BanneretMachineWakeError>()(
  "BanneretMachineWakeError",
  {
    code: Schema.Literals(["not_person", "no_command"]),
    message: Schema.String,
  },
) {}

export const machineWakeRpcs = [
  Rpc.make(BANNERET_MACHINE_WAKE_WS_METHOD, {
    payload: BanneretMachineWakeRequest,
    success: BanneretMachineWakeResult,
    error: Schema.Union([EnvironmentAuthorizationError, BanneretMachineWakeError]),
  }),
] as const;

export const MACHINE_WAKE_RPC_SCOPES = {
  [BANNERET_MACHINE_WAKE_WS_METHOD]: AuthOrchestrationOperateScope,
} as const;
export const MACHINE_WAKE_RPC_AGGREGATES = {
  [BANNERET_MACHINE_WAKE_WS_METHOD]: "server",
} as const;
