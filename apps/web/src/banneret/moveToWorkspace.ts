// Banneret Hub: "Move to workspace" for a project. A move writes only the project's own folder
// claim, and a company gets the project only after a confirm that names its folder.
import {
  moveProjectFolderClaim,
  type BanneretWorkspace,
  type ContextMenuItem,
  type LocalApi,
} from "@t3tools/contracts";

import { toastManager } from "../components/ui/toast";
import type { SidebarProjectGroupMember, SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { projectClaimKeys, projectOwnership } from "./workspaces.logic";
import { currentWorkspaces, saveWorkspaces } from "./workspacesStore";

export const MOVE = "move-to-workspace";

const machineOf = (project: SidebarProjectGroupMember) =>
  project.environmentLabel ?? "Unnamed machine";

/** The submenu of a project row; null where there is no workspace to move between. */
export function moveToWorkspaceItem(
  group: SidebarProjectSnapshot,
  workspaces: ReadonlyArray<BanneretWorkspace>,
): ContextMenuItem<string> | null {
  if (group.isScratch || workspaces.length === 0) return null;
  const targets = (project: SidebarProjectGroupMember, index: number) => {
    const owner = projectOwnership(project, workspaces);
    return [{ id: null, name: "Default" }, ...workspaces].map(({ id, name }) => ({
      id: `${MOVE}:${index}:${id ?? ""}`,
      label: name,
      // An unclear owner (null) disables nothing: every choice settles it.
      disabled: owner !== null && (owner?.id ?? null) === id,
    }));
  };
  const members = group.memberProjects;
  return {
    id: MOVE,
    label: "Move to workspace",
    children:
      members.length === 1
        ? targets(members[0]!, 0)
        : members.map((project, index) => ({
            id: `${MOVE}-from:${index}`,
            label: `${machineOf(project)} · ${project.workspaceRoot}`,
            children: targets(project, index),
          })),
  };
}

/** Moves one project, or says why not. Resolves to whether anything was saved. */
export async function moveToWorkspace(
  api: LocalApi,
  project: SidebarProjectGroupMember,
  targetId: string | null,
): Promise<boolean> {
  const plan = () =>
    moveProjectFolderClaim({
      workspaces: currentWorkspaces(),
      ...projectClaimKeys(project),
      targetId,
      now: new Date().toISOString(),
    });
  const target = currentWorkspaces().find((workspace) => workspace.id === targetId);
  if (targetId !== null && target === undefined) return false;
  let move = plan();
  if ("changes" in move && move.changes.length > 0 && target?.kind === "enterprise") {
    const confirmed = await api.dialogs.confirm(
      `Share ${project.title} with ${target.name}?\n${machineOf(project)} · ${project.workspaceRoot}`,
    );
    if (!confirmed) return false;
    // The workspaces can have changed while the question was open.
    move = plan();
  }
  if ("blockedBy" in move) {
    toastManager.add({
      type: "error",
      title: `Could not move ${project.title}`,
      description: `${move.blockedBy.map((workspace) => workspace.name).join(", ")} claims its repository. Move it to Default, or move the whole repository in Manage workspaces.`,
    });
    return false;
  }
  if (move.changes.length === 0) return false;
  void saveWorkspaces(move.changes);
  return true;
}
