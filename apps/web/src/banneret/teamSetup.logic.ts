// Banneret Hub: the Team page's Setup rows, from the relay's machine list and the set it offers.
import { type BanneretRelayMachine, isEnvironmentMachineKind } from "@t3tools/contracts";

import type { SetupMachine, SkillsStatus, TeamSetup } from "./TeamSetupView";

function status(setup: BanneretRelayMachine["setup"], latest: string): SkillsStatus {
  if (!setup) return "off";
  if (setup.state === "updating") return "updating";
  if (setup.state === "changed") return "changed";
  // A machine that has not heard of a newer set still says it is up to date.
  return setup.state === "up_to_date" && setup.bundleSha === latest ? "inSync" : "behind";
}

/** Machines that differ first, machines without company skills last. */
const rank: Record<SkillsStatus, number> = {
  changed: 0,
  behind: 0,
  updating: 1,
  inSync: 1,
  off: 2,
};

/** `latest` is null when the company's server offers no skills to install. */
export function teamSetup(
  latest: string | null,
  machines: ReadonlyArray<BanneretRelayMachine>,
): TeamSetup {
  if (latest === null) return { state: "unavailable" };
  const rows = machines
    .filter((machine) => machine.revokedAt === undefined)
    .map((machine): SetupMachine => ({
      id: machine.id,
      name: machine.label,
      kind: isEnvironmentMachineKind(machine.kind) ? machine.kind : "server",
      status: status(machine.setup, latest),
      version: machine.setup?.bundleSha ?? null,
    }))
    .sort((a, b) => rank[a.status] - rank[b.status]);
  return rows.every((row) => row.status === "off")
    ? { state: "off" }
    : { state: "machines", latest, machines: rows };
}
