// Banneret Hub: New thread starts in the active workspace, in one of its projects or No project.
// Neither another workspace's chat on the route nor the last-used project may decide otherwise.
import { readProjects } from "../state/entities";
import type { Project } from "../types";
import { filterProjectsForWorkspace } from "./workspaces.logic";
import { currentWorkspaces, useWorkspacesStore } from "./workspacesStore";

/** {@link useWorkspaceScopedProjects} outside React. */
export function readWorkspaceScopedProjects() {
  return filterProjectsForWorkspace(
    readProjects(),
    currentWorkspaces(),
    useWorkspacesStore.getState().activeId,
  );
}

/** The thread or draft New thread may start from: none when its project is another workspace's. */
export function inActiveWorkspace<
  T extends { readonly environmentId: string; readonly projectId: string },
>(viewed: T | null, projects: ReadonlyArray<Project>, scoped: ReadonlyArray<Project>): T | null {
  if (viewed === null) return null;
  const isViewed = (project: Project) =>
    project.environmentId === viewed.environmentId && project.id === viewed.projectId;
  // A project that has not loaded yet is nobody else's.
  return projects.some(isViewed) && !scoped.some(isViewed) ? null : viewed;
}
