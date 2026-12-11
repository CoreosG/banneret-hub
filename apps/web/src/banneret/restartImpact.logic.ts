// Banneret Hub: which machines a restart confirmation counts, and what their counts add up to
// (PRD-MACH-restart-keeps-background-jobs R6).
import type { BanneretRestartImpact, BanneretRestartKind, EnvironmentId } from "@t3tools/contracts";

import { totalRestartImpact } from "../components/sidebar/updateEverything.logic";

/** What is known about one machine: still counting, null for no answer, or its counts. */
export type RestartReading = "checking" | BanneretRestartImpact | null;

export type RestartReadings = ReadonlyMap<EnvironmentId, RestartReading>;

export interface RestartTarget {
  readonly environmentId: EnvironmentId;
  readonly restart: BanneretRestartKind;
  readonly connected: boolean;
}

/**
 * The machines an update restarts: the servers it moves, and, when this app reinstalls, every server
 * it hosts. A disconnected one stays in, so it reads as uncounted instead of idle.
 */
export function restartTargets(
  machines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly connected: boolean;
    readonly hostedByThisApp: boolean;
  }>,
  servers: ReadonlyArray<{ readonly environmentId: EnvironmentId }>,
  reinstallsApp: boolean,
): ReadonlyArray<RestartTarget> {
  const updated = new Set(servers.map((server) => server.environmentId));
  return machines.flatMap(({ environmentId, connected, hostedByThisApp }) => {
    const reinstalled = reinstallsApp && hostedByThisApp;
    return reinstalled || updated.has(environmentId)
      ? [{ environmentId, connected, restart: reinstalled ? "restart" : "update" }]
      : [];
  });
}

/** What the dialog shows for the machines still ticked: only they restart. */
export function restartConfirmation(
  rows: ReadonlyArray<{ readonly environmentId: EnvironmentId | null; readonly label: string }>,
  readings: RestartReadings | undefined,
  unticked: ReadonlySet<EnvironmentId>,
) {
  const lines = new Map<EnvironmentId, RestartReading>();
  const counted: Array<{ label: string; impact: BanneretRestartImpact | null }> = [];
  for (const { environmentId, label } of rows) {
    if (environmentId === null || unticked.has(environmentId)) continue;
    const reading = readings?.get(environmentId);
    if (reading === undefined) continue;
    lines.set(environmentId, reading);
    if (reading !== "checking") counted.push({ label, impact: reading });
  }
  const counting = lines.size > counted.length;
  const total = totalRestartImpact(counted);
  return {
    lines,
    counted,
    counting,
    keptJobs: total.keptJobs,
    stopsWork: !counting && total.defaultToCancel,
  };
}

/** Whether any machine has work to stop, or could not say. */
export function mayStopWork(readings: RestartReadings | undefined): boolean {
  return totalRestartImpact(
    [...(readings?.values() ?? [])].flatMap((reading) =>
      reading === "checking" ? [] : [{ label: "", impact: reading }],
    ),
  ).defaultToCancel;
}
