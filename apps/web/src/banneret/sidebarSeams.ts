// Banneret Hub: everything upstream's Sidebar.tsx takes from the fork, behind its one import.
export { EnterpriseSidebarRows } from "./EnterpriseSidebarRows";
export { threadMenuFor } from "./threadMenu";
export { useBanneretThreadMenu } from "./chat/headerMenu";
export { useWorkspaceScopeProjectKeys as useScope } from "./useWorkspaceScopedThreads";
export { WorkspaceNoThreads } from "./WorkspaceNoThreads";
export { projectMenu } from "./projectOfferMenu";
export { useProjectMoveMenu } from "./moveToWorkspaceMenu";
export { useProjectLifecycleMenu } from "./projectLifecycle";
import { useScratchProject } from "../hooks/useScratchProject";
import { useWithoutArchivedProjects } from "./projectLifecycle";
import { useWithoutShownOrchestrators } from "./sidebarOrchestrators";
import { useWorkspaceScopedThreads as useScopedThreads } from "./useWorkspaceScopedThreads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { NewThreadHandler } from "../hooks/useHandleNewThread";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";

export function useStartFolderThread(handleNewThread: NewThreadHandler) {
  const { startScratchThread } = useScratchProject();
  return (group: SidebarProjectSnapshot, target: Parameters<NewThreadHandler>[0]) =>
    group.isScratch ? startScratchThread(group.environmentId) : handleNewThread(target);
}

export { useSidebarDraftWorkspaceFilter } from "./useWorkspaceScopedThreads";

/**
 * The sidebar's threads: the workspace's own, without archived projects' and without the main
 * orchestrator its row above shows.
 */
export function useWorkspaceScopedThreads<T extends EnvironmentThreadShell>(
  threads: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return useWithoutArchivedProjects(useWithoutShownOrchestrators(useScopedThreads(threads)));
}
export { QuietProjectsButton, useKeepSidebarFolder } from "./sidebarQuietProjects";
export { useWorkspaceBinding } from "./workspaceScope";
export { useInWorkspaceWindow, useSidebarProjectScope } from "./workspaceWindowSidebar";
