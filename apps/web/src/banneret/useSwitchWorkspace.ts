// Banneret Hub: how the switcher, the command palette and a new workspace make a workspace active.
// A chat of another workspace stays hidden once it is not the active one, so the route leaves it:
// for the workspace's last route, else Home.
import { useRouter } from "@tanstack/react-router";

import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import { selectWorkspaceTab } from "./tabs/workspaceTabsActions";
import { useThreadTargetProject } from "./useRouteProject";
import type { ActiveWorkspaceId } from "./workspaces.logic";
import { useWorkspaceRouteDecision } from "./WorkspacesHost";
import { setActiveWorkspace } from "./workspacesStore";

export function useSwitchWorkspace() {
  const router = useRouter();
  const connected = useConnectedEnvironmentIds();
  const primary = usePrimaryEnvironmentId();
  const { shownTarget } = useShownThreadRouteTarget();
  const { targetId } = useWorkspaceRouteDecision(useThreadTargetProject(shownTarget));
  return (next: ActiveWorkspaceId) => {
    if (shownTarget && targetId !== next) {
      void selectWorkspaceTab(router, next, { primary, connected }, { homeFallback: true }).catch(
        (error: unknown) => console.error("Could not switch workspace", error),
      );
      return;
    }
    setActiveWorkspace(next);
  };
}
