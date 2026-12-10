import type { EnvironmentId } from "@t3tools/contracts";
// Banneret Hub: the threads the active, or bound, workspace lists. The sidebar reads its threads through this,
// so a workspace shows only its own projects' threads.
import { scratchDraftOwner, useScratchOwners } from "./scratchOwnership";
import { useProjects } from "../state/entities";
import {
  effectiveWorkspaceId,
  filterThreadsForWorkspace,
  isWorkspaceScratch,
  workspaceIdForProject,
  workspaceScopeProjectKeys,
} from "./workspaces.logic";
import { useWorkspaces, useWorkspacesStore } from "./workspacesStore";
import { useScopedWorkspaceChoice } from "./workspaceScope";

export function useWorkspaceScopedThreads<
  TThread extends Parameters<typeof filterThreadsForWorkspace>[0][number],
>(threads: ReadonlyArray<TThread>): ReadonlyArray<TThread> {
  const projects = useProjects();
  const workspaces = useWorkspaces();
  const activeId = useScopedWorkspaceChoice();
  const owners = useScratchOwners((state) => state.byEnvironment);
  const loaded = useWorkspacesStore((state) => state.byEnvironment);
  return filterThreadsForWorkspace(threads, projects, workspaces, activeId, owners, loaded);
}

/**
 * The sidebar's project scope with "All projects" narrowed to the workspace, for the older settled
 * threads the server counts and pages, which the thread filter above cannot reach.
 */
export function useWorkspaceScopeProjectKeys(
  scopedProjectKeys: ReadonlySet<string> | null,
): ReadonlySet<string> | null {
  const projects = useProjects();
  const workspaces = useWorkspaces();
  const activeId = useScopedWorkspaceChoice();
  return workspaceScopeProjectKeys(scopedProjectKeys, projects, workspaces, activeId);
}

export function useSidebarDraftWorkspaceFilter() {
  const projects = useProjects();
  const workspaces = useWorkspaces();
  const active = effectiveWorkspaceId(useScopedWorkspaceChoice(), workspaces);
  const byKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project]),
  );
  return (draft: {
    environmentId: EnvironmentId;
    projectId: string;
    logicalProjectKey?: string | null;
  }) => {
    const project = byKey.get(`${draft.environmentId}:${draft.projectId}`);
    return (
      project === undefined ||
      (isWorkspaceScratch(project)
        ? effectiveWorkspaceId(scratchDraftOwner(draft.logicalProjectKey) ?? null, workspaces)
        : workspaceIdForProject(project, workspaces)) === active
    );
  };
}
