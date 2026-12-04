import { useOpenThreadFamily } from "../components/ThreadRouteView";
import { useThreadShell } from "../state/entities";
import { useEnvironmentShellStatus } from "../state/shell";
import { isThreadRouteSnapshotAuthoritative } from "../threadRoutes";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { useThreadTargetProject } from "./useRouteProject";
import { useWorkspaceRouteDecision } from "./WorkspacesHost";

export function useWorkspaceThreadRoute() {
  const route = useShownThreadRouteTarget();
  const ref = route.shownTarget?.kind === "server" ? route.shownTarget.threadRef : null;
  const shell = useThreadShell(ref);
  const status = useEnvironmentShellStatus(ref?.environmentId ?? null);
  // A settled chat may be absent from the sidebar shell. Load its family before deciding access.
  useOpenThreadFamily(ref, shell === null && isThreadRouteSnapshotAuthoritative(status));
  const { decision } = useWorkspaceRouteDecision(useThreadTargetProject(route.shownTarget));
  return { ...route, shownTarget: decision === null ? route.shownTarget : null };
}
