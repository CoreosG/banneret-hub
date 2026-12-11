import type {
  BanneretMachinePolicyStatus,
  BanneretRelayMachine,
  MachinePolicyRefusal,
} from "@t3tools/contracts";

import type { PolicyRefusal } from "./MachinePolicy";

const REFUSALS: Record<MachinePolicyRefusal, PolicyRefusal> = {
  bad_signature: "signature",
  unsupported: "appTooOld",
  older_revision: "older",
};

/** Why this machine refused its company's policy; undefined when it did not. */
export const policyRefusal = (
  own: BanneretMachinePolicyStatus | undefined,
): PolicyRefusal | undefined =>
  own?.state === "refused" && own.refusal ? REFUSALS[own.refusal] : undefined;

/**
 * What a row of the Machines list says about the company's policy; undefined when nothing is wrong.
 * `own` is what the machine reading the list says about itself, which beats the relay's older view of
 * it. Any other machine is only known to the relay as up to date or not. While the list is
 * `relayOutdated` (see `machineStatus`), no other machine is called offline.
 */
export function machinePolicyRow(
  machine: Pick<BanneretRelayMachine, "thisMachine" | "policyOutdated" | "revokedAt" | "connected">,
  own: BanneretMachinePolicyStatus | undefined,
  relayOutdated = false,
) {
  if (machine.revokedAt !== undefined) return undefined;
  if (!machine.thisMachine)
    return machine.policyOutdated
      ? ({
          status: "outdated",
          thisMachine: false,
          offline: !relayOutdated && !machine.connected,
        } as const)
      : undefined;
  const refusal = policyRefusal(own);
  if (refusal) return { status: "refused", refusal } as const;
  return own?.state === "outdated"
    ? ({ status: "outdated", thisMachine: true, offline: false } as const)
    : undefined;
}
