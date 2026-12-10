// Banneret Hub: a company's shared machine judges its load by the company's pool warnings, so the
// sidebar warning and the Machines dialog follow them. Every other machine has none set, which leaves
// HostResources on its built-in levels.
import type { HostPressureLevel, WarningPolicy } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Ref from "effect/Ref";

import type { HostStalls, PressureLevels } from "../../resourceTelemetry/HostResources.ts";

export const CompanyThresholds = Context.Reference<Ref.Ref<WarningPolicy | null>>(
  "banneret/resources/CompanyThresholds",
  { defaultValue: () => Ref.makeUnsafe<WarningPolicy | null>(null) },
);

// The same hysteresis as the built-in levels: left only well below where it was entered.
const STALL_EXIT_RATIO = 0.4;
const DISK_EXIT_RATIO = 1.25;

/**
 * Stalls follow the company's `host_busy` thresholds instead of the built-in ones; an unreadable
 * kind keeps the built-in level. Disk also turns severe at the company's quota threshold, and a
 * disk the built-in levels call full stays severe.
 */
export function companyPressureLevels(
  previous: PressureLevels,
  builtIn: PressureLevels,
  reading: {
    readonly stalls: HostStalls;
    readonly diskFreeBytes: number | null;
    readonly diskTotalBytes: number | null;
  },
  warnings: WarningPolicy,
): PressureLevels {
  const stall = (
    kind: "memory" | "cpu" | "io",
    value: number | undefined,
    limit: number,
  ): HostPressureLevel => {
    if (value === undefined) return builtIn[kind];
    return value > (previous[kind] === "severe" ? limit * STALL_EXIT_RATIO : limit)
      ? "severe"
      : "none";
  };
  const { diskFreeBytes, diskTotalBytes } = reading;
  const diskPastQuota =
    diskFreeBytes !== null &&
    diskTotalBytes !== null &&
    diskFreeBytes <=
      ((diskTotalBytes * (100 - warnings.quota_percent)) / 100) *
        (previous.disk === "severe" ? DISK_EXIT_RATIO : 1);
  return {
    memory: stall(
      "memory",
      reading.stalls.memory?.full.avg60,
      warnings.host_busy.memory_full_avg60,
    ),
    cpu: stall("cpu", reading.stalls.cpu?.some.avg60, warnings.host_busy.cpu_some_avg60),
    io: stall("io", reading.stalls.io?.some.avg60, warnings.host_busy.io_some_avg60),
    disk: diskPastQuota ? "severe" : builtIn.disk,
  };
}
