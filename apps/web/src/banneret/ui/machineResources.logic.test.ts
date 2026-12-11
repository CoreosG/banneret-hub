import { CALM_HOST_PRESSURE, type HostPressure, type ResourceReport } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { machineView } from "./machineResources.logic";

const GiB = 1024 ** 3;
const report = (
  pressure: HostPressure,
  notMeasured: ResourceReport["own"]["notMeasured"] = null,
): ResourceReport => ({
  machine: { pressure, memoryTotalBytes: 16 * GiB },
  recentOomKill: false,
  cpuCores: 1,
  coreLimit: 8,
  own: {
    measuredAt: "2026-12-10T00:00:00.000Z",
    notMeasured,
    disk: null,
    inodes: null,
    memory: null,
    cpu: null,
    pids: null,
    pressure: { cpu: null, io: null, memory: null },
  },
  host: {
    pressure: { cpu: null, io: null, memory: null },
    busy: false,
    memAvailableBytes: 6 * GiB,
    poolMemoryUsedBytes: null,
    poolMemoryLimitBytes: null,
  },
});
const relay = {
  pressure: { cpu: null, io: null, memory: null },
  busy: true,
  memAvailableBytes: null,
  poolMemoryUsedBytes: null,
  poolMemoryLimitBytes: null,
  freeSlots: {},
};

it("names what the sidebar warns about, over the relay's older reading", () => {
  const view = machineView(
    report({ ...CALM_HOST_PRESSURE, memory: "severe", cpu: "severe", io: "severe" }),
    relay,
  );
  expect(view.chip).toBe("Low on memory · Machine overloaded");
  expect(view.busy).toBe(true);
  // Elevated pressure earns no warning in either place.
  expect(machineView(report({ ...CALM_HOST_PRESSURE, memory: "elevated" }), relay).chip).toBe(
    "Host available",
  );
});

it("repeats the relay's reading for a machine with no direct one", () => {
  expect(machineView(null, relay).chip).toBe("Host busy");
});

it("says what Windows cannot read", () => {
  const view = machineView(report(CALM_HOST_PRESSURE, "windows"), undefined);
  expect(view.unavailable).toBe("Not available on Windows");
  expect(view.detail).toBe("Memory, CPU and I/O pressure: Not available on Windows");
  expect(view.hostMemory).toEqual({ used: 10 * GiB, limit: 16 * GiB, warn: false });
});

it("names the systems that cannot size folders", () => {
  const on = (system: ResourceReport["own"]["notMeasured"]) =>
    machineView(report(CALM_HOST_PRESSURE, system), undefined).noFolderSizes;
  expect([on("windows"), on("macos"), on("missing_files"), on(null)]).toEqual([
    "Windows",
    "macOS",
    null,
    null,
  ]);
});
