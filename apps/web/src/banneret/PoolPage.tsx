import { Link } from "@tanstack/react-router";
import { LaptopIcon } from "lucide-react";
import { useEnvironment, usePrimaryEnvironmentId } from "../state/environments";
import { useActiveWorkspaceId } from "./featuresStore";
import { personalNetworkSection, usePersonalPool } from "./PersonalPoolSettings";
import { useEnrolmentStore } from "./enrolmentStore";
import { useState } from "react";
import {
  DEFAULT_WORKSPACE_LABEL,
  AuthOrchestrationOperateScope,
  EnvironmentId,
  type PersonalPoolStatus,
  type PoolResources,
  type WorkspaceReceipt,
} from "@t3tools/contracts";
import { SidebarInset } from "../components/ui/sidebar";
import { useEnvironmentScope } from "../state/session";
import { Button } from "../components/ui/button";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { isElectron } from "../env";
import { enrolmentRpc, type RelayTarget } from "./enrolmentStore";
import { useEnterpriseFeed } from "./useEnterpriseFeed";
import {
  ResourceBar,
  SeatPressure,
  SeatWarnings,
  bytes,
  sandboxSlotsLabel,
  usePoolReading,
  usePoolSeatReading,
  useReadingOutcome,
} from "./ui/MachineResources";
import { PageHeader } from "./ui/PageHeader";

import { SandboxControls } from "./SandboxControls";
import { useSandboxControlPerson } from "./SandboxControlSettings";

const labels = {
  asked: "Requested",
  approved: "Approved",
  ready_to_join: "Ready to join",
  active: "Active",
  suspended: "Suspended",
  removed: "Removed",
};

function HostCard({
  host,
  seat,
  pool,
  taskId,
  target,
  canRequest,
  canChooseMode,
}: {
  pool: PoolResources;
  taskId?: string | undefined;
  host: PoolResources["hosts"][number];
  seat: PoolResources["me"]["workspaces"][number] | undefined;
  target: RelayTarget;
  canRequest: boolean;
  canChooseMode: boolean;
}) {
  const [receipt, setReceipt] = useState<typeof WorkspaceReceipt.Type | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const state = seat?.state ?? receipt?.state;
  const limits = host.policy?.limits;
  const contention = host.reporting ? host.contention : null;
  const quota = host.reporting ? seat?.resources : null;
  const report = usePoolSeatReading(target, host, !!seat?.resources);
  const own = report?.own;
  return (
    <section className="space-y-2 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">{host.hostId}</h2>
      <p>
        {limits
          ? `Capacity: ${host.workspaces === "on" ? `${limits.workspaceLimits.max} workspaces, ` : ""}${sandboxSlotsLabel(limits.sandbox_slots)} sandbox slots`
          : "Capacity unavailable"}
      </p>
      <p>
        {contention
          ? `${contention.busy ? "Host busy" : "Host reporting"} · ${sandboxSlotsLabel(contention.freeSlots)} sandbox slots free`
          : "No current host reading"}
      </p>
      {contention && (
        <p>
          {Object.entries(contention.pressure)
            .map(
              ([kind, sample]) =>
                kind.toUpperCase() +
                " " +
                (sample
                  ? (kind === "memory" ? sample.full : sample.some).avg60 + "%"
                  : "unmeasured"),
            )
            .join(" · ")}{" "}
          (60s pressure)
        </p>
      )}
      <p>
        {host.heldCount} sandbox {host.heldCount === 1 ? "slot" : "slots"} held ·{" "}
        {host.waitingCount} waiting
      </p>
      {state && <p role="status">Your workspace: {labels[state]}</p>}
      {(quota || own) && (
        <div className="grid gap-3 sm:grid-cols-2">
          <ResourceBar
            name="Storage quota"
            meter={quota?.disk ?? own?.disk ?? null}
            format={bytes}
          />
          <ResourceBar name="Inodes" meter={quota?.inodes ?? own?.inodes ?? null} />
          {own?.memory && <ResourceBar name="Memory" meter={own.memory} format={bytes} />}
          {own?.pids && <ResourceBar name="Processes" meter={own.pids} />}
          {report?.cpuCores != null && (
            <ResourceBar
              name="CPU cores"
              meter={{
                used: report.cpuCores,
                limit: report.coreLimit,
                warn: own?.cpu?.warn ?? false,
              }}
              format={(value) => value.toFixed(2)}
            />
          )}
        </div>
      )}
      <SeatWarnings quota={quota} report={report} />
      <SeatPressure report={report} />
      {report?.recentOomKill && (
        <span className="block text-destructive text-xs">Out-of-memory kill</span>
      )}
      {(state === "ready_to_join" || state === "active") && (
        <p>
          Use the SSH login and seat port from your administrator. Forward that port to the same
          port on your desktop. From your seat login run <code>banneret pair</code>, then open its
          one-time link in Banneret Hub on your desktop. In your company's Machines dialog choose
          Join for that seat and confirm your sign-in code. Select the seat environment to open a
          project. To link agents, enable Linked environments in desktop Labs. In Settings →
          Environments link from your desktop using the forwarded address and a fresh pairing code.
        </p>
      )}
      {host.workspaces === "on" && !state && (
        <Button
          disabled={!canRequest || pending || !host.reporting}
          onClick={async () => {
            setPending(true);
            const result = await enrolmentRpc.requestWorkspace(target, host.hostId);
            if (result.ok) {
              setReceipt(result.value);
              setError("");
            } else setError(result.message);
            setPending(false);
          }}
        >
          Request a workspace on a shared machine
        </Button>
      )}
      <SandboxControls
        {...{ pool, taskId, target, canChooseMode }}
        hostId={host.hostId}
        enabled={canRequest}
      />
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
function PersonalHostCard({
  host,
  pool,
  target,
  local,
  taskId,
}: {
  host: PoolResources["hosts"][number];
  pool: PoolResources;
  target: RelayTarget;
  local?: typeof PersonalPoolStatus.Type | undefined;
  taskId?: string | undefined;
}) {
  const machine = useEnrolmentStore(
    (state) =>
      Object.entries(state.views).find(([, views]) =>
        views?.some(
          (view) =>
            view.relayOrigin === target.relayOrigin && `personal-${view.machineId}` === host.hostId,
        ),
      )?.[0],
  );
  const ownerId = local ? target.environmentId : machine ? EnvironmentId.make(machine) : null;
  const owner = useEnvironment(ownerId);
  const runtime = useReadingOutcome(!local && ownerId ? `${host.hostId}/${ownerId}` : null, () =>
    enrolmentRpc.personalRuntime({ ...target, environmentId: ownerId! }),
  );
  const reading = runtime?.ok && runtime.value?.hostId === host.hostId ? runtime.value : null;
  const enabled = useEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope);
  const person = useSandboxControlPerson(target.environmentId, enabled);
  const label = owner?.label ?? host.personalLabel ?? "Personal machine";
  const count = (local ?? reading)?.allowlist.length;
  const slots = host.policy?.limits.sandbox_slots;
  const free = host.contention?.freeSlots;
  const editable = ownerId !== null && (local !== undefined || reading !== null);
  const removed = local?.removed === true;
  return (
    <section className="space-y-2 rounded-lg border bg-card p-4" aria-label={label}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <LaptopIcon className="size-4 text-muted-foreground" aria-hidden />
        <h2 className="font-semibold">{label}</h2>
        <span className="rounded bg-muted px-1.5 py-0.5 text-xs">Personal host</span>
        <span className="text-sm text-muted-foreground">
          {removed ? "Removed" : host.reporting ? "Host reporting" : "Offline"}
        </span>
      </div>
      <p className="text-sm text-muted-foreground">
        Only you can book here. This machine enforces the limits.
      </p>
      <p className="text-sm">
        Network: outbound only ·{" "}
        {count === undefined ? "Allowlist unavailable" : `Allowlist (${count})`}{" "}
        {editable && (
          <Link
            to="/settings/connections"
            search={{ machine: ownerId! }}
            hash={personalNetworkSection}
            className="underline underline-offset-2"
            aria-label="Edit network allowlist"
          >
            Edit
          </Link>
        )}
      </p>
      {removed ? (
        <p role="status" className="text-sm text-muted-foreground">
          Bookings on this host are ending.
        </p>
      ) : host.reporting && slots ? (
        <p className="text-sm">
          Capacity: {sandboxSlotsLabel(slots)} sandbox slots
          {free && ` · ${sandboxSlotsLabel(free)} free`}
        </p>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          No current host reading. Reconnect {label} to book here.
        </p>
      )}
      <SandboxControls
        {...{ pool, target, taskId }}
        hostId={host.hostId}
        enabled={enabled && host.reporting && (local !== undefined || (person && reading !== null))}
        canChooseMode={person}
        personalLabel={label}
        hideBookingForm={removed}
        request={
          local ? (action) => enrolmentRpc.personalBooking(target.environmentId, action) : undefined
        }
      />
    </section>
  );
}

function PersonalPoolPage() {
  const environmentId = usePrimaryEnvironmentId();
  const response = usePersonalPool(environmentId);
  const local = response?.ok ? response.value : null;
  const pool = local?.pool;
  return (
    <SidebarInset role="main" className="scrollbar-gutter-both h-dvh overflow-y-auto">
      <WorkspacePageHeader electron={isElectron}>
        {DEFAULT_WORKSPACE_LABEL} / Pool
      </WorkspacePageHeader>
      <div className="mx-auto w-full max-w-4xl space-y-4 p-6">
        <PageHeader title="Pool" />
        {local && pool && environmentId && pool.hosts.length > 0 ? (
          pool.hosts.map((host) => (
            <PersonalHostCard
              key={host.hostId}
              {...{ local, host, pool }}
              target={{ environmentId, relayOrigin: "personal" }}
            />
          ))
        ) : (
          <p className="text-sm">
            {response && !response.ok ? (
              "Open Pool from your confirmed Hub session."
            ) : (
              <>
                {local?.removed
                  ? "This machine was removed from Pool."
                  : "Set up your personal host to book sandboxes."}{" "}
                <Link to="/settings/connections" className="underline underline-offset-2">
                  Open Environments
                </Link>
              </>
            )}
          </p>
        )}
      </div>
    </SidebarInset>
  );
}

export function PoolPage({ taskId }: { taskId?: string | undefined } = {}) {
  const active = useActiveWorkspaceId();
  return active === null ? <PersonalPoolPage /> : <CompanyPoolPage taskId={taskId} />;
}

function CompanyPoolPage({ taskId }: { taskId?: string | undefined }) {
  const enterprise = useEnterpriseFeed();

  const enabled = enterprise?.feed.sections.includes("pool") ?? false;
  const reading = usePoolReading(enterprise?.target ?? null, enabled);
  const pool = reading.state === "read" && reading.outcome.ok ? reading.outcome.value : null;
  const environmentId = enterprise?.environmentId ?? null;
  const canRequest = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const hasControlModes = pool?.hosts.some((host) => host.policy?.control !== undefined) ?? false;
  const canChooseMode = useSandboxControlPerson(environmentId, canRequest && hasControlModes);
  if (!enterprise || !enabled) return null;
  return (
    <SidebarInset role="main" className="scrollbar-gutter-both h-dvh overflow-y-auto">
      <WorkspacePageHeader electron={isElectron}>
        {enterprise.workspace.name} / Pool
      </WorkspacePageHeader>
      <div className="mx-auto w-full max-w-4xl space-y-4 p-6">
        <PageHeader title="Pool" />
        {reading.state === "off" ? (
          <p className="text-sm">Shared machines are off for {enterprise.workspace.name}.</p>
        ) : reading.state === "read" && !reading.outcome.ok ? (
          <p role="alert" className="text-sm">
            Could not read Pool: {reading.outcome.message}
          </p>
        ) : !pool ? (
          <p role="status">Waiting for pool resources.</p>
        ) : pool.hosts.length === 0 ? (
          <p className="text-sm">
            {pool.personal === "on" ? (
              <>
                Register a personal host to book here.{" "}
                <Link to="/settings/connections" className="underline underline-offset-2">
                  Open Environments
                </Link>
              </>
            ) : (
              "No shared hosts."
            )}
          </p>
        ) : (
          [...pool.hosts]
            .sort((a, b) => Number(b.kind === "personal") - Number(a.kind === "personal"))
            .map((host) =>
              host.kind === "personal" ? (
                <PersonalHostCard
                  key={host.hostId}
                  {...{ host, taskId, pool }}
                  target={enterprise.target}
                />
              ) : (
                <HostCard
                  key={JSON.stringify([
                    enterprise.environmentId,
                    enterprise.target.relayOrigin,
                    enterprise.enrolment.me?.login,
                    host.hostId,
                  ])}
                  taskId={taskId}
                  pool={pool}
                  host={host}
                  target={enterprise.target}
                  canRequest={canRequest}
                  canChooseMode={canChooseMode}
                  seat={pool.me.workspaces.find((w) => w.hostId === host.hostId)}
                />
              ),
            )
        )}
      </div>
    </SidebarInset>
  );
}
