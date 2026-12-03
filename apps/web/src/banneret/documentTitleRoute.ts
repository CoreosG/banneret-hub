import { msg } from "gt-react";

import { useComposerDraftStore } from "../composerDraftStore";
import { m } from "../i18n/messages";
import type { AppRouter } from "../router";
import { resolveActiveThreadRouteRef, resolveThreadRouteTarget } from "../threadRoutes";

export function resolveTitleThreadRef(
  target: Parameters<typeof resolveActiveThreadRouteRef>[0],
  draft: Parameters<typeof resolveActiveThreadRouteRef>[1],
) {
  const redirect =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getPromotedDraftRedirect(target.draftId)
      : null;
  return resolveActiveThreadRouteRef(target, draft, redirect);
}

export function createDraftWindowTitle(router: AppRouter) {
  const readDraft = () =>
    resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {})?.kind === "draft";
  let isDraft = readDraft();
  return {
    read: () => (isDraft ? m(msg("New thread")) : null),
    update: () => {
      const wasDraft = isDraft;
      isDraft = readDraft();
      return wasDraft !== isDraft;
    },
  };
}
