// Banneret Hub: everything upstream's Sidebar.tsx takes from the fork, behind its one import.
export { EnterpriseSidebarRows } from "./EnterpriseSidebarRows";
export { threadMenuFor } from "./threadMenu";
export { useBanneretThreadMenu } from "./chat/headerMenu";
export { useWorkspaceScopeProjectKeys as useScope } from "./useWorkspaceScopedThreads";
export { WorkspaceNoThreads } from "./WorkspaceNoThreads";
export { projectMenu } from "./projectOfferMenu";
export { sidebarSearchCandidates } from "./sidebarOrphans";
export { useProjectMoveMenu } from "./moveToWorkspaceMenu";
export { useProjectLifecycleMenu } from "./projectLifecycle";
import { useScratchProject } from "../hooks/useScratchProject";
import { useWithoutArchivedProjects } from "./projectLifecycle";
import { useWithoutOrphans } from "./sidebarOrphans";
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
 * The sidebar's threads: the workspace's own, without archived projects', without the main
 * orchestrator its row above shows and, outside a search, without orphaned subagents.
 */
export function useWorkspaceScopedThreads<T extends EnvironmentThreadShell>(
  threads: ReadonlyArray<T>,
  searching: boolean,
): ReadonlyArray<T> {
  return useWithoutOrphans(
    useWithoutArchivedProjects(useWithoutShownOrchestrators(useScopedThreads(threads))),
    searching,
  );
}
export { QuietProjectsButton, useKeepSidebarFolder } from "./sidebarQuietProjects";
export { useWorkspaceBinding } from "./workspaceScope";
export { useInWorkspaceWindow, useSidebarProjectScope } from "./workspaceWindowSidebar";
