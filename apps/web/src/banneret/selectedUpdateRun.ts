import type { EnvironmentId } from "@t3tools/contracts";

import {
  type ProviderUpdateOptions,
  type SkippedMachines,
  withoutSkipped,
} from "./updateSelection";

export { isAttachedPrimary } from "./attachedServer";
export type { SkippedMachines } from "./updateSelection";

type Machine = { readonly environmentId: EnvironmentId };

interface Providers<ProviderMachine, Result> {
  readonly machines: readonly ProviderMachine[];
  readonly updateAll: (options?: ProviderUpdateOptions) => Promise<Result>;
}

export function forTargets<Server extends Machine, ProviderMachine extends Machine, Result>(
  servers: readonly Server[],
  providers: Providers<ProviderMachine, Result>,
) {
  return (unticked: SkippedMachines = new Set()) => ({
    servers: withoutSkipped(servers, unticked),
    providers: {
      machines: withoutSkipped(providers.machines, unticked),
      updateAll: (options?: ProviderUpdateOptions) =>
        providers.updateAll({ ...options, skipped: unticked }),
    },
  });
}
