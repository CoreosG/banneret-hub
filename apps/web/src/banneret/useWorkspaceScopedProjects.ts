// Banneret Hub: the projects the active, or bound, workspace shows. useSidebarProjectGroups reads its projects
// through useSidebarWorkspaceProjects, so the sidebar, its scope menu and the pull request page follow
// the workspace.
import type { Project } from "../types";
import { filterProjectsForWorkspace, sidebarProjectsForWorkspace } from "./workspaces.logic";
import { useWorkspaces } from "./workspacesStore";
import { useScopedWorkspaceChoice } from "./workspaceScope";

export function useWorkspaceScopedProjects<TProject extends Project>(
  projects: ReadonlyArray<TProject>,
): ReadonlyArray<TProject> {
  const workspaces = useWorkspaces();
  const activeId = useScopedWorkspaceChoice();
  return filterProjectsForWorkspace(projects, workspaces, activeId);
}

export function useSidebarWorkspaceProjects<TProject extends Project>(
  projects: ReadonlyArray<TProject>,
): ReadonlyArray<TProject> {
  const workspaces = useWorkspaces();
  const activeId = useScopedWorkspaceChoice();
  return sidebarProjectsForWorkspace(projects, workspaces, activeId);
}
