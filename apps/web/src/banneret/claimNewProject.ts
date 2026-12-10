// Banneret Hub: a project added while a workspace is active joins it. Without a claim it would be
// Default's, and opening it would ask to switch back.
import {
  withWorkspaceClaims,
  workspaceOwnerOfKeys,
  workspaceOwnersByKey,
} from "@t3tools/contracts";
import { normalizeGitRemoteUrl } from "@t3tools/shared/git";

import {
  assignProjects,
  projectIdentityKeys,
  workspaceProjectKey,
  type ActiveWorkspaceId,
} from "./workspaces.logic";
import { currentWorkspaces, saveWorkspaces } from "./workspacesStore";
import type { Project } from "../types";

type NewProject = Pick<Project, "environmentId" | "workspaceRoot"> & {
  readonly repositoryIdentity?: Project["repositoryIdentity"];
  /** What was cloned, for a project whose repository identity has not arrived yet. */
  readonly remoteUrl?: string;
};

/**
 * For new projects only: claims the folder for the active workspace, even over another's claim on
 * the repository. A claimed folder stays put. In Default, a checkout of a company's repository
 * releases its folder instead. Returns whether a named workspace claimed it.
 */
export function claimNewProject(workspaceId: ActiveWorkspaceId, project: NewProject): boolean {
  const workspaces = currentWorkspaces();
  const workspace = workspaces.find((entry) => entry.id === workspaceId);
  // Default has nothing to do unless a company could claim the repository.
  if (!workspace && !workspaces.some((entry) => entry.kind === "enterprise")) return false;
  const owners = workspaceOwnersByKey(workspaces);
  const folder = workspaceProjectKey({ ...project, repositoryIdentity: null });
  if (owners.has(folder)) return false;
  const keys = projectIdentityKeys({
    ...project,
    repositoryIdentity: project.repositoryIdentity ?? null,
  });
  if (!project.repositoryIdentity && project.remoteUrl)
    keys.push(`repo:${normalizeGitRemoteUrl(project.remoteUrl)}`);
  const owner = workspaceOwnerOfKeys(owners, keys);
  const now = new Date().toISOString();
  if (!workspace) {
    if (owner?.kind === "enterprise")
      void saveWorkspaces([withWorkspaceClaims(owner, new Map([[folder, true]]), now)]);
    return false;
  }
  if (owner?.id === workspace.id) return false;
  void saveWorkspaces(
    assignProjects({
      workspaces,
      workspace,
      projectKeys: [...workspace.projectKeys, folder],
      now,
    }),
  );
  return true;
}
