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

export function title(router: AppRouter) {
  const readDraft = () =>
    resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {})?.kind === "draft";
  let isDraft = readDraft();
  return {
    read: () => (isDraft ? m(msg("New thread")) : null),
    /** Calls `onChange` once a rendered route has turned into a draft, or out of one. */
    watch: (onChange: () => void) =>
      router.subscribe("onRendered", () => {
        const wasDraft = isDraft;
        isDraft = readDraft();
        if (wasDraft !== isDraft) onChange();
      }),
  };
}
