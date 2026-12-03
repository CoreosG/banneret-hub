import type { EnvironmentId } from "@t3tools/contracts";

import {
  type ProviderUpdateOptions,
  type SkippedMachines,
  withoutSkipped,
} from "./updateSelection";

import type { ReportLocalUpdateError } from "~/components/sidebar/useUpdateEverything";

export { isAttachedPrimary } from "./attachedServer";

type Machine = { readonly environmentId: EnvironmentId };

export interface RunOptions {
  readonly unticked?: SkippedMachines;
  readonly downloadLocal?: (reportError: ReportLocalUpdateError) => Promise<boolean>;
  readonly installLocal?: (reportError: ReportLocalUpdateError) => Promise<boolean>;
}

interface Providers<ProviderMachine, Result> {
  readonly machines: readonly ProviderMachine[];
  readonly updateAll: (options?: ProviderUpdateOptions) => Promise<Result>;
}

export function forTargets<Server extends Machine, ProviderMachine extends Machine, Result>(
  servers: readonly Server[],
  providers: Providers<ProviderMachine, Result>,
) {
  return ({ unticked = new Set(), ...local }: RunOptions) => ({
    ...local,
    servers: withoutSkipped(servers, unticked),
    providers: {
      machines: withoutSkipped(providers.machines, unticked),
      updateAll: (options?: ProviderUpdateOptions) =>
        providers.updateAll({ ...options, skipped: unticked }),
    },
  });
}
