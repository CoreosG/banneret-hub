// Banneret Hub: asks a machine which of its links have a wake command, and to run one.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_MACHINE_WAKE_WS_METHOD,
  type BanneretMachineWakeRequest,
  type BanneretWakeableMachine,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

const command = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:machine-wake",
  tag: BANNERET_MACHINE_WAKE_WS_METHOD,
});

/** The machines with a wake command, or none when the machine asked cannot say (an older server). */
export async function askMachineWake(
  environmentId: EnvironmentId,
  input: BanneretMachineWakeRequest,
): Promise<ReadonlyArray<BanneretWakeableMachine>> {
  const reply = await runAtomCommand(
    appAtomRegistry,
    command,
    { environmentId, input },
    { reportFailure: false, reportDefect: false },
  );
  return reply._tag === "Success" ? reply.value.machines : [];
}

// Dropped when nothing reads it, so each opening of the dialog looks again.
export const wakeableAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(Effect.promise(() => askMachineWake(environmentId, { kind: "list" }))).pipe(
    Atom.withLabel(`banneret:wakeable:${environmentId}`),
  ),
);
