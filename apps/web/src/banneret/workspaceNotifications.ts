import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { DEFAULT_WORKSPACE_LABEL } from "@t3tools/contracts";
import { readProject } from "../state/entities";
import { useScratchOwners } from "./scratchOwnership";
import { effectiveWorkspaceId, workspaceIdForThread } from "./workspaces.logic";
import { currentWorkspaces, useWorkspacesStore } from "./workspacesStore";

const describeNotification = (
  thread: EnvironmentThreadShell,
  completion: boolean,
  state: ReturnType<typeof useWorkspacesStore.getState>,
  owners: ReturnType<typeof useScratchOwners.getState>["byEnvironment"],
) => {
  const workspaces = currentWorkspaces(state);
  const project = readProject({ environmentId: thread.environmentId, projectId: thread.projectId });
  const id = project ? workspaceIdForThread(thread, project, workspaces, owners) : null;
  if (id === effectiveWorkspaceId(state.activeId, workspaces)) return thread.title;
  // Its workspace is named only when known: an unloaded project or an unassigned thread says none.
  const name = !project
    ? undefined
    : id === null
      ? DEFAULT_WORKSPACE_LABEL
      : workspaces.find((workspace) => workspace.id === id)?.name;
  const thing = name === undefined ? "A thread" : `A thread in ${name}`;
  return completion ? `${thing} finished.` : `${thing} needs attention.`;
};

/**
 * Whether the thread is in the active workspace. The sidebar's project filter lists only the
 * active workspace's projects, so it decides only for these threads.
 */
export const inActiveWorkspace = (thread: EnvironmentThreadShell) => {
  const state = useWorkspacesStore.getState();
  const workspaces = currentWorkspaces(state);
  const project = readProject({ environmentId: thread.environmentId, projectId: thread.projectId });
  return (
    (project
      ? workspaceIdForThread(thread, project, workspaces, useScratchOwners.getState().byEnvironment)
      : null) === effectiveWorkspaceId(state.activeId, workspaces)
  );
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
