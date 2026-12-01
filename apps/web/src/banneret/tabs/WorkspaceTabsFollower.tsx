// Banneret Hub: remembers, for each workspace tab, the last route shown in it, in both tab modes.
// A thread or draft belongs to its project's workspace, whichever one is active, so a link to
// another company's thread is never saved as this one's. Scratch chats and company pages belong to
// the active workspace; Personal has no company pages.
import { useLocation, useParams } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { resolveThreadRouteTarget } from "../../threadRoutes";
import { useRouteProject } from "../useRouteProject";
import { effectiveWorkspaceId, workspaceIdForProject } from "../workspaces.logic";
import { useWorkspaces, useWorkspacesLoaded, useWorkspacesStore } from "../workspacesStore";
import { isCompanyPath, tabKeyOf, type WorkspaceRoute } from "./workspaceTabs.logic";
import { remember, useWorkspaceTabsStore } from "./workspaceTabsStore";

export function WorkspaceTabsFollower() {
  const workspaces = useWorkspaces();
  const activeId = effectiveWorkspaceId(
    useWorkspacesStore((state) => state.activeId),
    workspaces,
  );
  const company = workspaces.some((w) => w.id === activeId && w.relay !== undefined);
  const selecting = useWorkspaceTabsStore((state) => state.selecting);

  // The chat's address comes from the same route params as its project, so both always agree.
  const target = resolveThreadRouteTarget(useParams({ strict: false }));
  const draft = useComposerDraftStore((store) =>
    target?.kind === "draft" ? store.getDraftSession(target.draftId) : null,
  );
  const project = useRouteProject()?.project ?? null;
  // Before a machine's workspaces load, every project would look like Personal's.
  const loaded = useWorkspacesLoaded(project?.environmentId ?? null);
  const page = useLocation({
    select: (location) =>
      isCompanyPath(location.pathname) ? location.pathname + location.searchStr : null,
  });

  const chatHref =
    target === null
      ? null
      : target.kind === "draft"
        ? `/draft/${target.draftId}`
        : `/${target.threadRef.environmentId}/${target.threadRef.threadId}`;
  const href = chatHref ?? page;
  const owner =
    chatHref === null
      ? company
        ? activeId
        : undefined
      : project === null || !loaded
        ? undefined
        : project.isScratch
          ? activeId
          : workspaceIdForProject(project, workspaces);
  const ownerKey = owner === undefined ? null : tabKeyOf(owner);

  const observe = useEffectEvent((shownHref: string) => {
    if (owner === undefined) return;
    const ref = target?.kind === "server" ? target.threadRef : draft;
    const route: WorkspaceRoute = {
      href: shownHref,
      threadRef: ref === null ? null : { environmentId: ref.environmentId, threadId: ref.threadId },
    };
    remember(owner, route);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the route the router shows, once it and its workspace are known
  useEffect(() => {
    if (selecting === null && href !== null && ownerKey !== null) observe(href);
  }, [selecting, href, ownerKey]);
  return null;
}
