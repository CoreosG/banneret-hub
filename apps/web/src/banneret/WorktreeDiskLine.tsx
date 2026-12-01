// Banneret Hub: one line per machine in the Machines dialog with the disk its worktrees use.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_WORKTREES_WS_METHODS,
  type EnvironmentId,
  type WorktreeDiskUsage,
} from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { bytes, useReading } from "./ui/MachineResources";

const diskCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:worktree-disk",
  tag: BANNERET_WORKTREES_WS_METHODS.disk,
});

export const worktreeDiskRpc = {
  disk: async (environmentId: EnvironmentId) => {
    const reply = await runAtomCommand(appAtomRegistry, diskCommand, { environmentId, input: {} });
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
  const usage = useReading(props.environmentId, () => worktreeDiskRpc.disk(props.environmentId));
  return usage === null ? null : (
    <p className="text-muted-foreground text-xs">{worktreeDiskText(usage)}</p>
  );
}
