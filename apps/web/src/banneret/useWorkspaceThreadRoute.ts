import { useAtomValue } from "@effect/atom-react";
import { DEVICE_UNCONFIRMED_ERROR } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useRef } from "react";

import { useOpenThreadFamily, useThreadLoadFailure } from "../components/ThreadRouteView";
import { useComposerDraftStore } from "../composerDraftStore";
import { useThreadShell } from "../state/entities";
import { environmentUnreachableAtom } from "../state/presentation";
import { useEnvironmentShellStatus } from "../state/shell";
import { environmentThreadStateAtom, useEnvironmentThread } from "../state/threads";
import { isThreadRouteSnapshotAuthoritative, resolveThreadRouteRenderState } from "../threadRoutes";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useThreadTargetProject } from "./useRouteProject";
import { useWorkspaceRouteDecision } from "./WorkspacesHost";

/**
 * A thread refused until this device is confirmed joins the list once it is. It is loaded then,
 * not at the next timed retry.
 */
function useLoadOnceListed(ref: ScopedThreadRef | null, refused: boolean, listed: boolean) {
  const environmentId = ref?.environmentId;
  const threadId = ref?.threadId;
  const waiting = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server again for a thread it refused, once it lists it
  useEffect(() => {
    if (environmentId === undefined || threadId === undefined) return;
    if (refused) {
      waiting.current = threadId;
    } else if (listed && waiting.current === threadId) {
      waiting.current = null;
      appAtomRegistry.refresh(environmentThreadStateAtom(environmentId, threadId));
    }
  }, [environmentId, threadId, refused, listed]);
}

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
  const renderState = resolveThreadRouteRenderState({
    bootstrapComplete: isThreadRouteSnapshotAuthoritative(status),
    serverThreadExists: false,
    serverThreadDeleted: false,
    unlistedThreadDetail: detail,
    draftThreadExists: false,
    environmentUnreachable: useAtomValue(environmentUnreachableAtom(ref?.environmentId ?? null)),
  });
  const loadFailure = useThreadLoadFailure(shell === null ? ref : null, renderState, detail.error);
  useLoadOnceListed(ref, loadFailure === DEVICE_UNCONFIRMED_ERROR, shell !== null);
  // A chat that was removed, will not load or is on a machine out of reach has no workspace to
  // wait for. The route view has to see it, to leave it or to say why.
  const unplaced =
    routed === null &&
    (draftId !== null
      ? promoted === null
      : detail.status === "deleted" || renderState === "unreachable" || loadFailure !== null);
  return { ...route, shownTarget: decision === null || unplaced ? route.shownTarget : null };
}
