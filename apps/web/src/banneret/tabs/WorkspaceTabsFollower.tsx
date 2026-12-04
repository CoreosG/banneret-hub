// Banneret Hub: remembers each workspace tab's last route, in both tab modes. A thread or draft
// belongs to its project's workspace. A company page or scratch chat belongs to the workspace
// active when its address came up (Personal has no company pages): a later switch saves nothing.
import { useLocation, useParams } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef } from "react";

import { isAppModalPage } from "../../components/sidebar/mainAppLocation";
import { useComposerDraftStore } from "../../composerDraftStore";
import { resolveThreadRouteTarget } from "../../threadRoutes";
import { useRouteProject } from "../useRouteProject";
import { scratchDraftOwner, useScratchOwners } from "../scratchOwnership";
import {
  effectiveWorkspaceId,
  isWorkspaceScratch,
  workspaceIdForThread,
} from "../workspaces.logic";
import { useWorkspaces, useWorkspacesLoaded, useWorkspacesStore } from "../workspacesStore";
import { isCompanyPath, tabKeyOf, type WorkspaceRoute } from "./workspaceTabs.logic";
import { remember, useWorkspaceTabsStore } from "./workspaceTabsStore";

interface Shown {
  readonly href: string;
  readonly chosenId: string | null | undefined;
}

interface Observed {
  readonly href: string | null;
  readonly ownerKey: string | null;
  readonly chosenId: string | null;
  readonly modal: boolean;
}

export function WorkspaceTabsFollower() {
  const workspaces = useWorkspaces();
  // The device's choice, known before the workspaces that make it effective have loaded.
  const chosenId = useWorkspacesStore((state) => state.activeId);
  const activeId = effectiveWorkspaceId(chosenId, workspaces);
  const company = workspaces.some((w) => w.id === activeId && w.relay !== undefined);
  const selecting = useWorkspaceTabsStore((state) => state.selecting);

  // The chat's address comes from the same route params as its project, so both always agree.
  const target = resolveThreadRouteTarget(useParams({ strict: false }));
  const draft = useComposerDraftStore((store) =>
    target?.kind === "draft" ? store.getDraftSession(target.draftId) : null,
  );
  const routeProject = useRouteProject();
  const project = routeProject?.project ?? null;
  const owners = useScratchOwners((state) => state.byEnvironment);
  const draftOwner = scratchDraftOwner(routeProject?.draftKey);
  // Before a machine's workspaces load, every project would look like Personal's.
  const loaded = useWorkspacesLoaded(project?.environmentId ?? null);
  const page = useLocation({
    select: (location) =>
      isCompanyPath(location.pathname) ? location.pathname + location.searchStr : null,
  });
  const modal = useLocation({ select: (location) => isAppModalPage(location.pathname) });

  const chatHref =
    target === null
      ? null
      : target.kind === "draft"
        ? `/draft/${target.draftId}`
        : `/${target.threadRef.environmentId}/${target.threadRef.threadId}`;
  const href = chatHref ?? page;
  const followsActive = chatHref === null;
  const owner =
    chatHref === null
      ? company
        ? activeId
        : undefined
      : !routeProject || !project || !loaded
        ? undefined
        : isWorkspaceScratch(project) && routeProject.draftKey !== undefined
          ? effectiveWorkspaceId(draftOwner ?? null, workspaces)
          : isWorkspaceScratch(project) &&
              routeProject.source?.scratchWorkspaceId === undefined &&
              !Object.hasOwn(owners, routeProject.environmentId) &&
              workspaces.length > 0
            ? undefined
            : workspaceIdForThread(routeProject, project, workspaces, owners);
  const ownerKey = owner === undefined ? null : tabKeyOf(owner);

  // Memory only: the address in front and the choice when it came up (none known for the one a
  // start or reload finds). Set when the address changes and no tab click is under way. Null after
  // an address that is neither a chat nor a company page; Settings and Usage open over it.
  const shown = useRef<Shown | null | undefined>(undefined);
  const observe = useEffectEvent((now: Observed) => {
    const front = now.href;
    if (front === null) {
      if (!now.modal) shown.current = null;
      return;
    }
    if (shown.current === undefined) {
      shown.current = { href: front, chosenId: undefined };
    } else if (shown.current?.href !== front) {
      shown.current = { href: front, chosenId: now.chosenId };
    }
    const stale = followsActive && shown.current.chosenId !== now.chosenId;
    if (now.ownerKey === null || owner === undefined || stale) return;
    const ref = target?.kind === "server" ? target.threadRef : draft;
    const route: WorkspaceRoute = {
      href: front,
      threadRef: ref === null ? null : { environmentId: ref.environmentId, threadId: ref.threadId },
    };
    remember(owner, route);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the route the router shows, once it and its workspace are known
  useEffect(() => {
    // A new owner alone, as when its project loads, is looked at too.
    if (selecting === null) observe({ href, ownerKey, chosenId, modal });
  }, [selecting, href, ownerKey, chosenId, modal]);
  return null;
}
