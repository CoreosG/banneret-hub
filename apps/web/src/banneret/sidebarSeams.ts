// Banneret Hub: everything upstream's Sidebar.tsx takes from the fork, behind its one import.
export { EnterpriseSidebarRows } from "./EnterpriseSidebarRows";
export { threadMenuFor } from "./threadMenu";
export { useBanneretThreadMenu } from "./chat/headerMenu";
export {
  useWorkspaceScopedThreads,
  useWorkspaceScopeProjectKeys as useScope,
} from "./useWorkspaceScopedThreads";
export { WorkspaceNoThreads } from "./WorkspaceNoThreads";
export { projectSetupMenu } from "./setupSync/SidebarProjectSetupSync";
import { useScratchProject } from "../hooks/useScratchProject";
import type { NewThreadHandler } from "../hooks/useHandleNewThread";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";

export function useStartFolderThread(handleNewThread: NewThreadHandler) {
  const { startScratchThread } = useScratchProject();
  return (group: SidebarProjectSnapshot, target: Parameters<NewThreadHandler>[0]) =>
    group.isScratch ? startScratchThread(group.environmentId) : handleNewThread(target);
}

export { useSidebarDraftWorkspaceFilter } from "./useWorkspaceScopedThreads";
