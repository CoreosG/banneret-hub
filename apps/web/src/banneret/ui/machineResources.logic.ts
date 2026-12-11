// Banneret Hub: what the Machines dialog says about a machine's load. For the viewer's own machine it
// repeats the server's judgement, the one behind the sidebar warning; for a shared machine read only
// through the relay it repeats the pool agent's.
import {
  type HostPressureKind,
  type PoolResources,
  type ResourceReport,
  severeHostPressureKinds,
} from "@t3tools/contracts";

type Contention = PoolResources["hosts"][number]["contention"];

// The sidebar warning's wording.
const severeLabels: Record<HostPressureKind, string> = {
  memory: "Low on memory",
  disk: "Almost out of disk space",
  cpu: "Machine overloaded",
  io: "Machine overloaded",
};

export function machineView(report: ResourceReport | null, contention: Contention | undefined) {
  const machine = report?.machine;
  const pressure = machine ? report.host : (contention ?? report?.host ?? null);
  const windows = report?.own.notMeasured === "windows";
  const macos = report?.own.notMeasured === "macos";
  const hostOnly = windows || macos;
  // The server sizes folders only on Linux.
  const noFolderSizes = windows ? "Windows" : macos ? "macOS" : null;
  const unavailable = windows ? "Not available on Windows" : "Not measured";
  const severe = machine ? severeHostPressureKinds(machine.pressure) : [];
  const busy = machine ? severe.length > 0 : (pressure?.busy ?? false);
  // Windows has no pressure counters; the others show them once all three were read.
  const measured =
    !windows && !!pressure && (pressure.busy || Object.values(pressure.pressure).every(Boolean));
  const chip = machine
    ? severe.length > 0
      ? [...new Set(severe.map((kind) => severeLabels[kind]))].join(" · ")
      : "Host available"
    : measured
      ? busy
        ? "Host busy"
        : "Host available"
      : windows
        ? "Host pressure: Not available on Windows"
        : "Host pressure not measured";
  const stalls =
    pressure &&
    (["cpu", "io", "memory"] as const)
      .map((key) => {
        const sample = pressure.pressure[key];
        return (
          key.toUpperCase() +
          " " +
          (sample
            ? (key === "memory" ? sample.full : sample.some).avg60.toFixed(1) + "%"
            : "not measured")
        );
      })
      .join(" · ");
  const detail = windows
    ? "Memory, CPU and I/O pressure: Not available on Windows"
    : stalls
      ? stalls + " · 60s pressure"
      : "No current pressure reading is available for this host.";
  const available = report?.host.memAvailableBytes;
  const hostMemory =
    hostOnly && machine && available != null
      ? {
          used: machine.memoryTotalBytes - available,
          limit: machine.memoryTotalBytes,
          warn: machine.pressure.memory === "severe",
        }
      : null;
  return {
    pressure,
    measured,
    busy,
    chip,
    detail,
    windows,
    hostOnly,
    noFolderSizes,
    unavailable,
    hostMemory,
  };
}
