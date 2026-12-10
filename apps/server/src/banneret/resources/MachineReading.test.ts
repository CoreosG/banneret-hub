import { CALM_HOST_PRESSURE, severeHostPressureKinds } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { CALM } from "../../resourceTelemetry/HostResources.ts";
import { companyPressureLevels } from "./CompanyThresholds.ts";
import { mergeMachineReading } from "./MachineReading.ts";
import type { SeatReading } from "./OwnCgroup.ts";

const GiB = 1024 ** 3;
const noStalls = { cpu: null, io: null, memory: null };
const stall = (some: number, full: number) => ({
  some: { avg10: some, avg60: some },
  full: { avg10: full, avg60: full },
});
const seat: SeatReading = {
  measuredAt: "2026-12-10T00:00:00.000Z",
  notMeasured: null,
  memory: { used: GiB, limit: 4 * GiB, floor: 0, oomKills: 0, warn: false },
  cpu: null,
  inodes: { used: 10, limit: 100, warn: false },
  pids: { used: 7, limit: null, warn: false },
  pressure: { cpu: null, io: null, memory: null },
  recentOomKill: false,
  cpuCores: 1.5,
  coreLimit: 2,
  poolMemoryUsedBytes: 8 * GiB,
  poolMemoryLimitBytes: 32 * GiB,
};
const host = {
  sampledAt: 0,
  cpuUtilization: 0.25,
  cpuCount: 8,
  availableMemoryBytes: 6 * GiB,
  totalMemoryBytes: 16 * GiB,
  diskFreeBytes: 10 * GiB,
  diskTotalBytes: 100 * GiB,
};

describe("merged machine reading", () => {
  it("takes host memory, disk and the judgement from HostResources, and limits from the seat", () => {
    const pressure = { ...CALM_HOST_PRESSURE, disk: "severe" as const };
    const report = mergeMachineReading({ seat, host, pressure, stalls: noStalls });
    expect(report.machine).toEqual({ pressure, memoryTotalBytes: 16 * GiB });
    expect(report.own.disk).toEqual({ used: 90 * GiB, limit: 100 * GiB, warn: true });
    expect(report.own.memory).toEqual(seat.memory);
    expect(report.own.pids).toEqual(seat.pids);
    expect(report.host).toEqual({
      pressure: noStalls,
      busy: true,
      memAvailableBytes: 6 * GiB,
      poolMemoryUsedBytes: 8 * GiB,
      poolMemoryLimitBytes: 32 * GiB,
    });
    expect([report.cpuCores, report.coreLimit]).toEqual([1.5, 2]);
  });

  it("warns about nothing the sidebar would not", () => {
    // 90% full, but not severe by the machine's levels.
    const report = mergeMachineReading({
      seat,
      host,
      pressure: { ...CALM_HOST_PRESSURE, disk: "elevated" },
      stalls: noStalls,
    });
    expect(report.own.disk?.warn).toBe(false);
    expect(report.host.busy).toBe(false);
  });

  it.each(["windows", "macos"] as const)("shows the host's CPU cores on %s", (notMeasured) => {
    const report = mergeMachineReading({
      seat: { ...seat, notMeasured, memory: null, cpuCores: null, coreLimit: null },
      host,
      pressure: CALM_HOST_PRESSURE,
      stalls: noStalls,
    });
    expect([report.cpuCores, report.coreLimit]).toEqual([2, 8]);
    expect(report.own.notMeasured).toBe(notMeasured);
  });
});

describe("company thresholds", () => {
  const warnings = {
    quota_percent: 85,
    memory_percent: 80,
    cpu_throttled_percent: 20,
    pids_percent: 80,
    pressure: { cpu: 40, memory: 10, io: 10 },
    host_busy: { memory_full_avg60: 2, io_some_avg60: 20, cpu_some_avg60: 50 },
  };
  const reading = { stalls: noStalls, diskFreeBytes: 50 * GiB, diskTotalBytes: 100 * GiB };

  it("judges stalls by the company's numbers instead of the built-in ones", () => {
    const levels = companyPressureLevels(
      CALM,
      { ...CALM, cpu: "severe" },
      { ...reading, stalls: { memory: stall(9, 3), cpu: stall(40, 0), io: stall(21, 0) } },
      warnings,
    );
    expect(levels).toEqual({ memory: "severe", cpu: "none", io: "severe", disk: "none" });
  });

  it("keeps the built-in level for a kind it cannot read", () => {
    const builtIn = { ...CALM, memory: "severe" as const, disk: "elevated" as const };
    expect(companyPressureLevels(CALM, builtIn, reading, warnings)).toEqual(builtIn);
  });

  it("warns at the company's quota, and leaves that level only well below it", () => {
    const at = (free: number, previous = CALM) =>
      companyPressureLevels(previous, CALM, { ...reading, diskFreeBytes: free * GiB }, warnings)
        .disk;
    expect(at(16)).toBe("none");
    expect(at(15)).toBe("severe");
    expect(at(18, { ...CALM, disk: "severe" })).toBe("severe");
    expect(at(19, { ...CALM, disk: "severe" })).toBe("none");
  });

  it("reaches the sidebar and the dialog as one judgement", () => {
    const levels = companyPressureLevels(
      CALM,
      CALM,
      { ...reading, diskFreeBytes: 10 * GiB },
      warnings,
    );
    const pressure = { ...CALM_HOST_PRESSURE, ...levels };
    const report = mergeMachineReading({
      seat,
      host: { ...host, diskFreeBytes: 10 * GiB },
      pressure,
      stalls: noStalls,
    });
    expect(severeHostPressureKinds(report.machine.pressure)).toEqual(["disk"]);
    expect(report.own.disk?.warn).toBe(true);
    expect(report.host.busy).toBe(true);
  });
});
