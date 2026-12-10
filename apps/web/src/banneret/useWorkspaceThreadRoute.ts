import { useOpenThreadFamily } from "../components/ThreadRouteView";
import { useComposerDraftStore } from "../composerDraftStore";
import { useThreadShell } from "../state/entities";
import { useEnvironmentShellStatus } from "../state/shell";
import { useEnvironmentThread } from "../state/threads";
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
  const routed = useThreadTargetProject(route.shownTarget);
  const { decision } = useWorkspaceRouteDecision(routed);
  const draftId = route.shownTarget?.kind === "draft" ? route.shownTarget.draftId : null;
  const promoted = useComposerDraftStore((store) =>
    draftId === null ? null : store.getPromotedDraftRedirect(draftId),
  );
  const detail = useEnvironmentThread(
    shell === null ? (ref?.environmentId ?? null) : null,
    shell === null ? (ref?.threadId ?? null) : null,
  );
  // A removed chat has no workspace to wait for. The route view has to see it to leave it.
  const removed =
    routed === null && (draftId !== null ? promoted === null : detail.status === "deleted");
  return { ...route, shownTarget: decision === null || removed ? route.shownTarget : null };
}
