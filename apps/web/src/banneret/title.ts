import { msg } from "gt-react";

import { useComposerDraftStore } from "../composerDraftStore";
import { m } from "../i18n/messages";
import type { AppRouter } from "../router";
import {
  resolveActiveThreadRouteRef as resolveThreadRef,
  resolveThreadRouteTarget,
} from "../threadRoutes";

export { resolveThreadRouteTarget };

export function resolveActiveThreadRouteRef(
  target: Parameters<typeof resolveThreadRef>[0],
  draft: Parameters<typeof resolveThreadRef>[1],
) {
  const redirect =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getPromotedDraftRedirect(target.draftId)
      : null;
  return resolveThreadRef(target, draft, redirect);
}

/** Refresh the title when a rendered route turns into a draft or out of one. */
export function title(router: AppRouter, onChange: () => void) {
  const readDraft = () =>
    resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {})?.kind === "draft";
  let isDraft = readDraft();
  router.subscribe("onRendered", () => {
    const wasDraft = isDraft;
    isDraft = readDraft();
    if (wasDraft !== isDraft) onChange();
  });
  return () => (isDraft ? m(msg("New thread")) : null);
}
