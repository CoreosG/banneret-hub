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
  const total =
    usage.worktreesBytes !== null
      ? bytes(usage.worktreesBytes)
      : usage.measuring
        ? "measuring…"
        : "not measured";
  const free =
    usage.freeBytes === null
      ? "free space not measured"
      : `${bytes(usage.freeBytes)} free on their disk`;
  return `Worktrees: ${total} · ${free}`;
}

export function WorktreeDiskLine(props: { readonly environmentId: EnvironmentId }) {
  const workspaceId = useActiveWorkspaceId();
  const available = useFeature(props.environmentId, workspaceId, "worktreeHousekeeping");
  return available ? <WorktreeDiskValue {...props} workspaceId={workspaceId} /> : null;
}

function WorktreeDiskValue(props: {
  readonly environmentId: EnvironmentId;
  readonly workspaceId: string | null;
}) {
  const usage = useReadingOutcome(JSON.stringify([props.environmentId, props.workspaceId]), () =>
    worktreeDiskRpc.disk(props.environmentId, props.workspaceId),
  );
  return usage === null ? null : (
    <p className="text-muted-foreground text-xs">
      {usage.ok ? worktreeDiskText(usage.value) : "Couldn't read disk use"}
    </p>
  );
}
