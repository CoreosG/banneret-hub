// Banneret Hub: a project added while a workspace is active joins it. Without a claim it would be
// Default's, and opening it would ask to switch back.
import {
  assignProjects,
  workspaceIdForProject,
  workspaceProjectKey,
  type ActiveWorkspaceId,
} from "./workspaces.logic";
import { currentWorkspaces, saveWorkspaces } from "./workspacesStore";
import type { Project } from "../types";

/**
 * Claims a just-created project, by its folder, for the workspace it was added in. Only for new
 * projects. Default needs no claim, and a project a workspace already holds, by this folder or its
 * repository, stays there. Returns whether it claimed.
 */
export function claimNewProject(
  workspaceId: ActiveWorkspaceId,
  project: Pick<Project, "environmentId" | "workspaceRoot" | "repositoryIdentity">,
): boolean {
  const workspaces = currentWorkspaces();
  const workspace = workspaces.find((entry) => entry.id === workspaceId);
  if (!workspace || workspaceIdForProject(project, workspaces) !== null) return false;
  const key = workspaceProjectKey({ ...project, repositoryIdentity: null });
  void saveWorkspaces(
    assignProjects({
      workspaces,
      workspace,
      projectKeys: [...workspace.projectKeys, key],
      now: new Date().toISOString(),
    }),
  );
  return true;
}
