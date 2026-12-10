// Banneret Hub: a removed project's chats go with it. Their tabs close, and neither the main pane
// nor closing Settings leads back to one.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";

import {
  getAppModalReturnThreadTarget,
  isAppModalPage,
  returnAppModalHome,
} from "../components/sidebar/mainAppLocation";
import { useComposerDraftStore } from "../composerDraftStore";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { toScopedRef } from "./tabs/tabActions";
import { close, useTabsStore } from "./tabs/tabsStore";

/**
 * Call once the project is removed and before its drafts are cleared. `threads` are the server
 * threads that went with it.
 */
export function leaveRemovedProject(
  router: AnyRouter,
  project: ScopedProjectRef,
  threads: ReadonlyArray<ScopedThreadRef>,
) {
  const drafts = useComposerDraftStore.getState();
  const draftRefs = Object.values(drafts.draftThreadsByThreadKey)
    .filter(
      (draft) =>
        draft.environmentId === project.environmentId && draft.projectId === project.projectId,
    )
    .map((draft) => scopeThreadRef(draft.environmentId, draft.threadId));
  const removed = new Set([...threads, ...draftRefs].map(scopedThreadKey));
  const isRemoved = (ref: ScopedThreadRef | null) =>
    ref !== null && removed.has(scopedThreadKey(ref));

  const modal = isAppModalPage(router.state.location.pathname);
  const shown = modal
    ? getAppModalReturnThreadTarget()
    : resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const session = shown?.kind === "draft" ? drafts.getDraftSession(shown.draftId) : null;
  const shownRef =
    shown?.kind === "server"
      ? shown.threadRef
      : session && scopeThreadRef(session.environmentId, session.threadId);

  const { tabs } = useTabsStore.getState();
  close(new Set(tabs.filter((tab) => isRemoved(toScopedRef(tab))).map((tab) => tab.id)));
  if (!isRemoved(shownRef)) return;
  if (modal) returnAppModalHome();
  else void router.navigate({ to: "/", replace: true });
}
