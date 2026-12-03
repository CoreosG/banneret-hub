import { useEffect, useState } from "react";
import { Spinner } from "../components/ui/spinner";
import { useActiveWorkspaceId, useFeature } from "./featuresStore";
// Banneret Hub: one line per machine in the Machines dialog with the disk its worktrees use.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_WORKTREES_WS_METHODS,
  type EnvironmentId,
  type WorktreeDiskUsage,
} from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { bytes, useReadingOutcome } from "./ui/MachineResources";

const diskCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:worktree-disk",
  tag: BANNERET_WORKTREES_WS_METHODS.disk,
});

export const worktreeDiskRpc = {
  disk: async (environmentId: EnvironmentId, workspaceId?: string | null) => {
    const reply = await runAtomCommand(appAtomRegistry, diskCommand, {
      environmentId,
      input: workspaceId === undefined ? {} : { workspaceId },
    });
    return reply._tag === "Success"
      ? { ok: true as const, value: reply.value }
      : { ok: false as const, message: "Disk use could not be read." };
  },
};

function worktreeDiskText(usage: WorktreeDiskUsage) {
  const total = usage.worktreesBytes === null ? "not measured" : bytes(usage.worktreesBytes);
  const free =
    usage.freeBytes === null
      ? "free space not measured"
      : `${bytes(usage.freeBytes)} free on their disk`;
  return `Worktrees: ${total} · ${free}`;
}

const SLOW_SECONDS = 10;

function DiskProgress() {
  const [elapsed, setElapsed] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- show elapsed time while the server is measuring
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - start) / 1000);
      setElapsed(seconds);
      if (seconds >= SLOW_SECONDS) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="flex items-center gap-1">
      <Spinner size="xs" aria-hidden="true" />
      {elapsed >= SLOW_SECONDS ? (
        <span role="status">
          {/* oxlint-disable-next-line t3code/no-em-dash-copy -- use the specified slow-measurement copy */}
          Still measuring — large worktrees take a while
        </span>
      ) : (
        <span>Measuring… {elapsed} s</span>
      )}
    </span>
  );
}

export function WorktreeDiskLine(props: { readonly environmentId: EnvironmentId }) {
  const workspaceId = useActiveWorkspaceId();
  const available = useFeature(props.environmentId, workspaceId, "worktreeHousekeeping");
  const key = JSON.stringify([props.environmentId, workspaceId]);
  return available ? <WorktreeDiskValue key={key} {...props} workspaceId={workspaceId} /> : null;
}

function WorktreeDiskValue(props: {
  readonly environmentId: EnvironmentId;
  readonly workspaceId: string | null;
}) {
  const usage = useReadingOutcome(
    JSON.stringify([props.environmentId, props.workspaceId]),
    () =>
      worktreeDiskRpc.disk(props.environmentId, props.workspaceId).catch(() => ({
        ok: false as const,
        message: "Disk use could not be read.",
      })),
    (outcome) => (outcome.ok && outcome.value.measuring ? 2000 : 15000),
  );
  const reading = usage?.ok ? usage.value : null;
  const measuring = usage === null || reading?.measuring;
  return (
    <div className="text-muted-foreground text-xs">
      {measuring && <DiskProgress />}
      {usage?.ok === false && <p>Couldn't read disk use</p>}
      {reading && (!reading.measuring || reading.worktreesBytes !== null) && (
        <p>{worktreeDiskText(reading)}</p>
      )}
      {reading?.measuring && reading.worktreesBytes === null && reading.freeBytes !== null && (
        <p>{bytes(reading.freeBytes)} free on their disk</p>
      )}
    </div>
  );
}
