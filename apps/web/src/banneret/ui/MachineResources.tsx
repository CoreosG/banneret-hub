import { useRelayFeature } from "../featuresStore";
import type { EnvironmentId, PoolResources, ResourceReport } from "@t3tools/contracts";
import { useEffectEvent, useEffect, useState } from "react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../../components/ui/tooltip";
import { useConnectedEnvironmentIds } from "../../state/environments";
import {
  enrolmentRpc,
  type RelayOutcome,
  type RelayTarget,
  useEnrolmentStore,
} from "../enrolmentStore";

export function useReadingOutcome<T>(
  key: string | null,
  read: () => Promise<RelayOutcome<T>>,
  refreshDelay: (outcome: RelayOutcome<T>) => number = () => 15000,
) {
  const [last, setLast] = useState<{ key: string; outcome: RelayOutcome<T> } | null>(null);
  const readCurrent = useEffectEvent(read);
  const nextDelay = useEffectEvent(refreshDelay);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep one current reading only while the machine is visible
  useEffect(() => {
    if (key === null) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const result = await readCurrent();
      if (!active || key === null) return;
      setLast({ key, outcome: result });
      timer = setTimeout(() => void refresh(), nextDelay(result));
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key]);
  return key !== null && last?.key === key ? last.outcome : null;
}

function useReading<T>(key: string | null, read: () => Promise<RelayOutcome<T>>) {
  const outcome = useReadingOutcome(key, read);
  return outcome?.ok ? outcome.value : null;
}
export function usePoolResources(target: RelayTarget | null, enabled: boolean) {
  const id = target?.environmentId,
    origin = target?.relayOrigin;
  const available = useRelayFeature(id, origin, "sharedMachines");
  const viewer = useEnrolmentStore((s) =>
    id
      ? s.views[id]?.find((v) => v.state === "configured" && v.relayOrigin === origin)?.me?.login
      : undefined,
  );
  const read = () => enrolmentRpc.pool({ environmentId: id!, relayOrigin: origin! });
  return useReading(
    id && origin && viewer && available && enabled ? JSON.stringify([id, origin, viewer]) : null,
    read,
  );
}
export const bytes = (v: number) =>
  v < 1024
    ? v + " B"
    : v < 2 ** 20
      ? (v / 1024).toFixed(1) + " KiB"
      : v >= 2 ** 30
        ? (v / 2 ** 30).toFixed(1) + " GiB"
        : (v / 2 ** 20).toFixed(1) + " MiB";
type Meter = NonNullable<ResourceReport["own"]["disk"]>;
export function ResourceBar({
  name,
  meter,
  format = String,
  unavailable = "Not measured",
}: {
  name: string;
  meter: Meter | null;
  unavailable?: string;
  format?: (v: number) => string;
}) {
  return (
    <span className="flex min-w-28 flex-col gap-1 text-xs">
      <span className="flex justify-between gap-2">
        <span>
          {name}
          {meter?.warn ? " · Warning" : ""}
        </span>
        <span className={meter?.warn ? "text-destructive" : "text-muted-foreground"}>
          {meter
            ? format(meter.used) +
              (meter.limit === null ? " / unlimited" : " / " + format(meter.limit))
            : unavailable}
        </span>
      </span>
      {meter?.limit != null && meter.limit > 0 && (
        <span className="h-1 overflow-hidden rounded-full bg-muted">
          <span
            className={meter.warn ? "block h-full bg-destructive" : "block h-full bg-primary"}
            style={{ width: Math.min(100, (100 * meter.used) / meter.limit) + "%" }}
          />
        </span>
      )}
    </span>
  );
}
export function sandboxSlotsLabel(slots: Readonly<Record<string, number>>) {
  return (
    Object.entries(slots)
      .map(([name, count]) => `${count} ${name}`)
      .join(", ") || "0"
  );
}

type PoolHost = PoolResources["hosts"][number];
type SeatResources = NonNullable<PoolResources["me"]["workspaces"][number]["resources"]>;

const seatWarningLabels = {
  memory: "Memory near limit",
  oomKill: "Out-of-memory kill",
  cpu: "CPU throttled",
  pids: "Process limit near",
  pressure: "Under pressure",
} as const;

export function SeatWarnings({
  quota,
  report,
}: {
  quota: SeatResources | null | undefined;
  report: ResourceReport | null;
}) {
  const warnings = quota?.warnings;
  if (!warnings) return null;
  const own = report?.own;
  const measured = {
    memory: own?.memory,
    oomKill: own?.memory || report?.recentOomKill,
    cpu: own?.cpu,
    pids: own?.pids,
    pressure: own && Object.values(own.pressure).some(Boolean),
  };
  const labels = (Object.keys(seatWarningLabels) as Array<keyof typeof seatWarningLabels>)
    .filter((key) => warnings[key] && !measured[key])
    .map((key) => seatWarningLabels[key]);
  return labels.length ? (
    <span className="block text-destructive text-xs">{labels.join(" · ")}</span>
  ) : null;
}

export function SeatPressure({ report }: { report: ResourceReport | null }) {
  const pressure = report?.own.pressure;
  if (!pressure) return null;
  const samples = Object.entries(pressure).flatMap(([kind, reading]) =>
    reading ? [kind.toUpperCase() + " " + reading.sample.some.avg60.toFixed(1) + "%"] : [],
  );
  return samples.length ? (
    <span className="block text-muted-foreground text-xs">
      Your pressure · {samples.join(" · ")}
    </span>
  ) : null;
}

function useDirectReading(
  target: RelayTarget,
  environmentId: EnvironmentId | null,
  owner: string | undefined,
  policy: NonNullable<PoolHost["policy"]>["warnings"] | undefined,
) {
  const key =
    environmentId && owner ? JSON.stringify([environmentId, target.relayOrigin, owner]) : null;
  return useReading(key, () => enrolmentRpc.resources(environmentId!, policy));
}

export function usePoolSeatReading(target: RelayTarget, host: PoolHost, hasSeat: boolean) {
  const views = useEnrolmentStore((state) => state.views);
  const machines = useEnrolmentStore((state) => state.machines);
  const connected = useConnectedEnvironmentIds();
  const owner = views[target.environmentId]?.find(
    (view) => view.relayOrigin === target.relayOrigin && view.state === "configured",
  )?.me?.login;
  const direct =
    hasSeat && owner
      ? connected.find(
          (id) =>
            machines[id]?.poolHostId === host.hostId &&
            views[id]?.some(
              (view) =>
                view.relayOrigin === target.relayOrigin &&
                view.state === "configured" &&
                view.me?.login === owner,
            ),
        )
      : undefined;
  return useDirectReading(target, direct ?? null, owner, host.policy?.warnings);
}

function ResourceSummary({
  report,
  host,
  workspace,
  mine,
  environmentId,
}: {
  report: ResourceReport | null;
  host: PoolHost | undefined;
  workspace?: PoolResources["me"]["workspaces"][number] | undefined;
  mine: boolean;
  environmentId: EnvironmentId | null;
}) {
  const [folders, setFolders] = useState<string | null>(null);
  const pressure = (host?.reporting ? host.contention : null) ?? (mine ? report?.host : null);
  const measured = pressure && (pressure.busy || Object.values(pressure.pressure).every(Boolean));
  const windows = mine ? report?.windowsHost : undefined;
  const unavailable = windows ? "Not available on Windows" : "Not measured";
  const chip = windows
    ? windows.memory.warn
      ? "High host memory use"
      : "Host memory available"
    : measured
      ? pressure.busy
        ? "Host busy"
        : "Host available"
      : "Host pressure not measured";
  const own = mine ? report?.own : null;
  const quota = mine && host?.reporting ? workspace?.resources : null;
  const disk = quota?.disk ?? own?.disk ?? null,
    inodes = quota?.inodes ?? own?.inodes ?? null;
  const warn =
    disk?.warn ||
    inodes?.warn ||
    own?.memory?.warn ||
    own?.pids?.warn ||
    own?.cpu?.warn ||
    Object.values(own?.pressure ?? {}).some((p) => p?.warn);
  const hostText =
    pressure &&
    ["cpu", "io", "memory"]
      .map((key) => {
        const sample = pressure.pressure[key as keyof typeof pressure.pressure];
        return (
          key.toUpperCase() +
          " " +
          (sample
            ? (key === "memory" ? sample.full : sample.some).avg60.toFixed(1) + "%"
            : "not measured")
        );
      })
      .join(" · ");
  return (
    <span className="flex min-w-0 flex-col gap-1.5 py-1 text-xs">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className={
                pressure?.busy
                  ? "w-fit rounded-full border border-destructive px-2 py-0.5 text-xs text-destructive"
                  : "w-fit rounded-full border px-2 py-0.5 text-xs"
              }
            />
          }
        >
          {chip}
        </TooltipTrigger>
        <TooltipPopup>
          {windows
            ? "Based on host memory use. PSI is not available on Windows."
            : hostText
              ? hostText + " · 60s pressure"
              : "No current pressure reading is available for this host."}
        </TooltipPopup>
      </Tooltip>
      {mine && measured && <span className="text-muted-foreground">{hostText} · 60s pressure</span>}
      {mine && pressure && (
        <span className="text-muted-foreground">
          {[
            pressure.memAvailableBytes === null
              ? null
              : bytes(pressure.memAvailableBytes) + " available on host",
            pressure.poolMemoryUsedBytes === null
              ? null
              : bytes(pressure.poolMemoryUsedBytes) +
                " pool RAM" +
                (pressure.poolMemoryLimitBytes === null
                  ? ""
                  : " / " + bytes(pressure.poolMemoryLimitBytes)),
            host?.reporting && host.contention
              ? `${sandboxSlotsLabel(host.contention.freeSlots)} sandbox slots free`
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      )}
      {mine && !own && !quota && (
        <span className="text-muted-foreground">Workspace resources not measured</span>
      )}
      {mine && <SeatWarnings quota={quota} report={report} />}
      {mine && (own || quota) && (
        <>
          <span className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
            <ResourceBar
              name={quota?.disk ? "Storage quota" : windows ? "Workspace drive" : "Home storage"}
              meter={disk}
              format={bytes}
            />
            <ResourceBar
              name={windows ? "Host memory" : "Memory"}
              meter={windows?.memory ?? own?.memory ?? null}
              format={bytes}
            />
            <ResourceBar
              name={windows ? "Host CPU cores" : "CPU cores"}
              meter={
                report?.cpuCores == null
                  ? null
                  : {
                      used: report.cpuCores,
                      limit: report.coreLimit,
                      warn: own?.cpu?.warn ?? false,
                    }
              }
              format={(v) => v.toFixed(2)}
            />
            <ResourceBar unavailable={unavailable} name="Processes" meter={own?.pids ?? null} />
            <ResourceBar unavailable={unavailable} name="Inodes" meter={inodes} />
          </span>
          {windows?.diskFreeBytes != null && (
            <span>{bytes(windows.diskFreeBytes)} free on workspace drive</span>
          )}
          <span className="text-muted-foreground">
            {own?.cpu
              ? "CPU throttled in " + own.cpu.throttledPercent.toFixed(1) + "% of periods (5 min)"
              : windows
                ? "CPU throttling: Not available on Windows"
                : "CPU throttling not measured"}
          </span>
          <SeatPressure report={report} />
          {report?.recentOomKill && (
            <span className="text-destructive">
              A process in your workspace was killed after it ran out of memory.
            </span>
          )}
          {warn && (
            <span className="font-medium">
              Near a resource limit. Clean up your home, pick another machine or use a sandbox on
              another host.
            </span>
          )}
          {warn && !windows && environmentId && (
            <button
              className="w-fit underline"
              type="button"
              onClick={() => {
                setFolders("Reading folder sizes…");
                void enrolmentRpc
                  .folders(environmentId)
                  .then((r) =>
                    setFolders(
                      r.ok
                        ? r.value.map((f) => f.name + " (" + bytes(f.bytes) + ")").join(", ") ||
                            "No folders found."
                        : r.message,
                    ),
                  );
              }}
            >
              Show largest folders
            </button>
          )}
          {folders && <span role="status">{folders}</span>}
        </>
      )}
    </span>
  );
}
export function MachineResources({
  target,
  machineId,
  hostId,
  owner,
  selected,
  pool,
}: {
  target: RelayTarget;
  machineId?: string | undefined;
  hostId?: string | undefined;
  owner: string | undefined;
  selected?: EnvironmentId;
  pool: PoolResources | null;
}) {
  const views = useEnrolmentStore((state) => state.views);
  const connected = useConnectedEnvironmentIds();
  const primary = views[target.environmentId]?.find(
    (v) => v.relayOrigin === target.relayOrigin && v.state === "configured",
  );
  const mine = !!owner && primary?.me?.login.toLowerCase() === owner.toLowerCase();
  const environmentId =
    (mine &&
      connected.find(
        (id) =>
          (!selected || selected === id) &&
          views[id]?.some(
            (v) =>
              v.relayOrigin === target.relayOrigin &&
              v.state === "configured" &&
              v.me?.login.toLowerCase() === owner.toLowerCase() &&
              (selected !== undefined || v.machineId === machineId),
          ),
      )) ||
    null;
  const host = pool?.hosts.find((h) => h.hostId === hostId);
  const report = useDirectReading(target, environmentId, owner, host?.policy?.warnings);
  return (
    <ResourceSummary
      key={JSON.stringify([environmentId, target.relayOrigin, owner])}
      mine={mine}
      report={report}
      environmentId={environmentId}
      host={host}
      workspace={mine ? pool?.me.workspaces.find((w) => w.hostId === hostId) : undefined}
    />
  );
}
