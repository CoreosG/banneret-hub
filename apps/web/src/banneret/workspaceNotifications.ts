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

const describeNotification = (
  thread: EnvironmentThreadShell,
  completion: boolean,
  { activeId, byEnvironment, local }: ReturnType<typeof useWorkspacesStore.getState>,
  owners: ReturnType<typeof useScratchOwners.getState>["byEnvironment"],
) => {
  const workspaces = resolveWorkspaces(local, ...Object.values(byEnvironment));
  const project = readProject({ environmentId: thread.environmentId, projectId: thread.projectId });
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

export const notificationDescription = (thread: EnvironmentThreadShell, completion: boolean) =>
  describeNotification(
    thread,
    completion,
    useWorkspacesStore.getState(),
    useScratchOwners.getState().byEnvironment,
  );

/** The toast may outlive the workspace that was active when the event arrived. */
export function WorkspaceNotificationDescription({
  thread,
  completion,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly completion: boolean;
}) {
  const workspaces = useWorkspacesStore();
  const owners = useScratchOwners((state) => state.byEnvironment);
  return describeNotification(thread, completion, workspaces, owners);
}
