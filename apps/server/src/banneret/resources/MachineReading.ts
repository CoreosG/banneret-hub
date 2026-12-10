// Banneret Hub: the Machines dialog's reading of this machine. Host memory, disk and pressure, and
// the judgement on them, are upstream's HostResources, the same ones behind the sidebar warning.
// OwnCgroup adds the limits only the fork reads.
import {
  BanneretRelayError,
  type HostPressure,
  type HostResourcesSnapshot,
  type ResourceReport,
  severeHostPressureKinds,
  type WarningPolicy,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as HostResources from "../../resourceTelemetry/HostResources.ts";
import { ownResources, type SeatReading } from "./OwnCgroup.ts";

export function mergeMachineReading(input: {
  readonly seat: SeatReading;
  readonly host: HostResourcesSnapshot;
  readonly pressure: HostPressure;
  readonly stalls: HostResources.HostStalls;
}) {
  const { host, pressure, stalls } = input;
  const { recentOomKill, cpuCores, coreLimit, poolMemoryUsedBytes, poolMemoryLimitBytes, ...seat } =
    input.seat;
  const total = host.diskTotalBytes ?? null;
  const free = host.diskFreeBytes ?? null;
  const disk =
    total === null || free === null || total <= 0
      ? null
      : { used: total - free, limit: total, warn: pressure.disk === "severe" };
  // Without cgroups there is no seat to measure, so the cores shown are the host's.
  const hostOnly = seat.notMeasured === "windows" || seat.notMeasured === "macos";
  return {
    machine: {
      // The dialog names no agents, so their thread IDs stay out of this reply.
      pressure: { ...pressure, heaviestAgents: [] },
      memoryTotalBytes: host.totalMemoryBytes,
    },
    recentOomKill,
    cpuCores: hostOnly
      ? host.cpuUtilization === null
        ? null
        : host.cpuUtilization * host.cpuCount
      : cpuCores,
    coreLimit: hostOnly ? host.cpuCount || null : coreLimit,
    own: {
      ...seat,
      notMeasured: seat.notMeasured ?? (disk === null ? "missing_files" : null),
      disk,
    },
    host: {
      pressure: stalls,
      busy: severeHostPressureKinds(pressure).length > 0,
      memAvailableBytes: host.availableMemoryBytes,
      poolMemoryUsedBytes,
      poolMemoryLimitBytes,
    },
  } satisfies ResourceReport;
}

export const readMachine = Effect.fn("BanneretResources.readMachine")(function* (
  policy?: WarningPolicy,
) {
  const hostResources = yield* HostResources.HostResources;
  return mergeMachineReading(
    yield* Effect.all(
      {
        seat: Effect.tryPromise({
          try: () => ownResources(policy),
          catch: () => new BanneretRelayError({ message: "Resources could not be read." }),
        }),
        host: hostResources.read,
        pressure: hostResources.readPressure,
        stalls: HostResources.readHostStalls,
      },
      { concurrency: "unbounded" },
    ),
  );
});
