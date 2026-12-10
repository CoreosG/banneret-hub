// Banneret Hub: the person's own workspace file transfer switch. A company workspace reads
// Personal's: a company's lock applies only on a machine it provides, which refuses at signing
// and at use (the server's transferAccess), never on the person's own machines.
import type { BanneretWorkspace, EnvironmentId } from "@t3tools/contracts";

import {
  readActiveWorkspaceId,
  readFeature,
  useActiveWorkspaceId,
  useFeature,
} from "./featuresStore";
import type { WorkspaceBinding } from "./workspaces.logic";
import { currentWorkspaces, useWorkspaces } from "./workspacesStore";

const switchWorkspace = (
  workspaceId: string | null,
  workspaces: ReadonlyArray<BanneretWorkspace>,
) =>
  workspaces.some((workspace) => workspace.id === workspaceId && workspace.kind === "enterprise")
    ? null
    : workspaceId;

export function useOwnTransferSwitch(environmentId: EnvironmentId | null) {
  const workspaceId = switchWorkspace(useActiveWorkspaceId(), useWorkspaces());
  return useFeature(environmentId, workspaceId, "workspaceFileTransfer");
}

/** {@link useOwnTransferSwitch} outside React. */
export function readOwnTransferSwitch(environmentId: EnvironmentId, binding: WorkspaceBinding) {
  const workspaceId = switchWorkspace(readActiveWorkspaceId(binding), currentWorkspaces());
  return readFeature(environmentId, workspaceId, "workspaceFileTransfer");
}
