// Banneret Hub: Archive and Remove in a project's sidebar menu, and what an archived project is
// left out of. Archive keeps the threads and files; Remove is Project settings' own action.
import { findProjectByPath } from "@t3tools/client-runtime/state/projects";
import type { ContextMenuItem, ContextMenuSource, LocalApi } from "@t3tools/contracts";
import { normalizeGitRemoteUrl } from "@t3tools/shared/git";

import { useProjectGroupUpdate, useProjectPin } from "../hooks/useProjectGroupUpdate";
import { useRemoveProject } from "../hooks/useRemoveProject";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useProjects } from "../state/entities";
import type { Project } from "../types";

const ARCHIVE = "archive-project";
const REMOVE = "remove-project";

/** What a project's menu ends with; No project offers neither. */
export function projectLifecycleItems(
  group: SidebarProjectSnapshot,
  canArchive: boolean,
): ContextMenuItem<string>[] {
  if (group.isScratch) return [];
  return [
    ...(canArchive
      ? [{ id: ARCHIVE, label: "Archive project", icon: "archive", separatorBefore: true }]
      : []),
    { id: REMOVE, label: "Remove project…", icon: "trash", destructive: true },
  ];
}

/** Carries out a picked item, if it is one of these; says whether it was. */
export function runProjectLifecycleItem(
  picked: string | null,
  group: SidebarProjectSnapshot,
  actions: {
    readonly archive: (members: SidebarProjectSnapshot["memberProjects"]) => void;
    readonly remove: (group: SidebarProjectSnapshot) => void;
  },
) {
  if (picked === ARCHIVE) actions.archive(group.memberProjects);
  else if (picked === REMOVE) actions.remove(group);
  else return false;
  return true;
}

/** Wraps `api` so a project's menu ends with Archive and Remove. */
export function useProjectLifecycleMenu() {
  const { updateProjectGroup } = useProjectGroupUpdate();
  const { canPinProjectGroup } = useProjectPin();
  const removeProject = useRemoveProject();
  return (api: LocalApi, group: SidebarProjectSnapshot): LocalApi => ({
    ...api,
    contextMenu: {
      ...api.contextMenu,
      show: async <T extends string>(
        items: readonly ContextMenuItem<T>[],
        position?: { x: number; y: number },
        source?: ContextMenuSource,
      ) => {
        const picked = await api.contextMenu.show<string>(
          // Pinning and archiving need the same server and the same permission.
          [...items, ...projectLifecycleItems(group, canPinProjectGroup(group))],
          position,
          source,
        );
        const handled = runProjectLifecycleItem(picked, group, {
          archive: (members) =>
            void updateProjectGroup(members, { archived: true }, "Failed to archive project"),
          remove: ({ memberProjects, displayName }) =>
            void removeProject({
              members: memberProjects,
              allMembers: memberProjects,
              groupMemberCount: memberProjects.length,
              hasOtherMembers: false,
              displayName,
            }),
        });
        return handled ? null : (picked as T | null);
      },
    },
  });
}

/** Drops the threads of archived projects: they are kept, but out of the sidebar. */
export function withoutArchivedProjects<
  TThread extends { readonly environmentId: string; readonly projectId: string },
>(threads: ReadonlyArray<TThread>, projects: ReadonlyArray<Project>): ReadonlyArray<TThread> {
  const archived = new Set(
    projects
      .filter((project) => project.archivedAt != null)
      .map((project) => `${project.environmentId}:${project.id}`),
  );
  if (archived.size === 0) return threads;
  return threads.filter((thread) => !archived.has(`${thread.environmentId}:${thread.projectId}`));
}

export function useWithoutArchivedProjects<
  TThread extends { readonly environmentId: string; readonly projectId: string },
>(threads: ReadonlyArray<TThread>) {
  return withoutArchivedProjects(threads, useProjects());
}

/** The archived project, with no other on its folder, that a clone of `remoteUrl` would repeat. */
export function findArchivedProjectOfRepository<
  TProject extends Pick<
    Project,
    "environmentId" | "workspaceRoot" | "archivedAt" | "repositoryIdentity"
  >,
>(projects: ReadonlyArray<TProject>, environmentId: string, remoteUrl: string) {
  const repository = normalizeGitRemoteUrl(remoteUrl);
  const onMachine = projects.filter((project) => project.environmentId === environmentId);
  return onMachine.find(
    (project) =>
      project.archivedAt != null &&
      project.repositoryIdentity?.canonicalKey === repository &&
      findProjectByPath(onMachine, project.workspaceRoot) === project,
  );
}
