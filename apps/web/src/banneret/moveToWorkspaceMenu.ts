// Banneret Hub: "Move to workspace" in a project's sidebar menus.
import type { ContextMenuItem, ContextMenuSource, LocalApi } from "@t3tools/contracts";

import { readLocalApi } from "../localApi";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { MOVE, moveToWorkspace, moveToWorkspaceItem } from "./moveToWorkspace";
import { useSwitchWorkspace } from "./useSwitchWorkspace";
import { effectiveWorkspaceId } from "./workspaces.logic";
import { currentWorkspaces, useWorkspacesStore } from "./workspacesStore";

/**
 * Wraps `api` so a project's menu ends with the move. A picked move is carried out here and reads as
 * no pick; any other item is returned as usual.
 */
export function useProjectMoveMenu() {
  const switchWorkspace = useSwitchWorkspace();
  return (api: LocalApi, group: SidebarProjectSnapshot): LocalApi => ({
    ...api,
    contextMenu: {
      ...api.contextMenu,
      show: async <T extends string>(
        items: readonly ContextMenuItem<T>[],
        position?: { x: number; y: number },
        source?: ContextMenuSource,
      ) => {
        const move = moveToWorkspaceItem(group, currentWorkspaces());
        const clicked = await api.contextMenu.show<string>(
          move === null ? items : [...items, move],
          position,
          source,
        );
        if (!clicked?.startsWith(`${MOVE}:`)) return clicked as T | null;
        const [, index, ...target] = clicked.split(":");
        const project = group.memberProjects[Number(index)];
        if (project && (await moveToWorkspace(api, project, target.join(":") || null))) {
          // The open chat's project can have left the active workspace: switching again leaves it.
          switchWorkspace(
            effectiveWorkspaceId(useWorkspacesStore.getState().activeId, currentWorkspaces()),
          );
        }
        return null;
      },
    },
  });
}

/**
 * The project dropdown's right-click: Project settings alone opens at once, as upstream does; with a
 * workspace to move to, a menu offers both.
 */
export function useProjectRowMenu() {
  const projectMoveMenu = useProjectMoveMenu();
  return (
    group: SidebarProjectSnapshot,
    at: { position: { x: number; y: number }; source: ContextMenuSource },
    settings: { label: string; open: () => void },
  ) => {
    const api = readLocalApi();
    if (!api || moveToWorkspaceItem(group, currentWorkspaces()) === null) {
      settings.open();
      return;
    }
    void projectMoveMenu(api, group)
      .contextMenu.show(
        [{ id: "project-settings", label: settings.label, icon: "settings" }],
        at.position,
        at.source,
      )
      .then((clicked) => {
        if (clicked === "project-settings") settings.open();
      });
  };
}
