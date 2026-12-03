import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { useThreadTargetProject } from "./useRouteProject";
import { useWorkspaceRouteDecision } from "./WorkspacesHost";

export function useWorkspaceThreadRoute() {
  const route = useShownThreadRouteTarget();
  const { decision } = useWorkspaceRouteDecision(useThreadTargetProject(route.shownTarget));
  return { ...route, shownTarget: decision === null ? route.shownTarget : null };
}
