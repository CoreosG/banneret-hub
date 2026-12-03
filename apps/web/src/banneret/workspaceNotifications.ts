import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { readProject } from "../state/entities";
import { useScratchOwners } from "./scratchOwnership";
import {
  effectiveWorkspaceId,
  isWorkspaceScratch,
  resolveWorkspaces,
  workspaceIdForThread,
} from "./workspaces.logic";
import { useWorkspacesStore } from "./workspacesStore";

export const notificationDescription = (thread: EnvironmentThreadShell, completion: boolean) => {
  const { activeId, byEnvironment, local } = useWorkspacesStore.getState();
  const workspaces = resolveWorkspaces(local, ...Object.values(byEnvironment));
  const project = readProject({ environmentId: thread.environmentId, projectId: thread.projectId });
  const owners = useScratchOwners.getState().byEnvironment;
  const ready = Object.hasOwn(byEnvironment, thread.environmentId);
  const knownOwner = thread.source?.scratchWorkspaceId;
  if (
    project &&
    (ready ||
      (knownOwner != null && workspaces.some((workspace) => workspace.id === knownOwner))) &&
    (!isWorkspaceScratch(project) ||
      knownOwner !== undefined ||
      Object.hasOwn(owners, thread.environmentId)) &&
    workspaceIdForThread(thread, project, workspaces, owners) ===
      effectiveWorkspaceId(activeId, workspaces)
  )
    return thread.title;
  return completion
    ? "A thread in another workspace finished."
    : "A thread in another workspace needs attention.";
};
