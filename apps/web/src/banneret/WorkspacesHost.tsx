// Banneret Hub: keeps workspaces loaded from every connected environment, switches to the workspace
// of a thread or draft opened from elsewhere, and hosts the workspace, Task and `/` search dialogs.
import { discardThreadPreview } from "./tabs/tabsStore";
import { FeaturesHost } from "./featuresStore";
import { PauseHost } from "./Pause";
import "./nativeSelect.css";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type {
  BanneretWorkspace,
  EnvironmentId,
  ScopedProjectRef,
  ScratchOwners,
} from "@t3tools/contracts";
import { useEffect, useRef } from "react";
import { useRouter, useRouterState } from "@tanstack/react-router";

import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import { CompanySearchHost } from "./CompanySearch";
import { ENROLMENT_POLL_MS, refreshEnrolment } from "./enrolmentStore";
import { TaskDialogHost } from "./TaskDialog";
import { useRouteProject, type RouteProject } from "./useRouteProject";
import { WorkspaceDialog } from "./WorkspaceDialog";
import { requestConfirmDialog } from "../confirmDialog";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { scratchDraftOwner, subscribeScratchOwners, useScratchOwners } from "./scratchOwnership";
import { ScratchOwnersRepairDialog } from "./ScratchOwnersRepair";
import {
  effectiveWorkspaceId,
  isWorkspaceScratch,
  workspaceIdForThread,
  workspaceSwitchTarget,
} from "./workspaces.logic";
import {
  currentWorkspaces,
  loadEnvironmentWorkspaces,
  setActiveWorkspace,
  useAllWorkspaces,
  useWorkspaces,
  useWorkspacesLoaded,
  useWorkspacesStore,
} from "./workspacesStore";

function useWorkspaceSync() {
  const connected = useConnectedEnvironmentIds();
  const loaded = useRef(new Set<EnvironmentId>());
  const ready = useRef(new Set<EnvironmentId>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to workspace ownership on connected machines
  useEffect(() => {
    const releases = connected.map(subscribeScratchOwners);
    return () => releases.forEach((release) => release());
  }, [connected]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads each environment's server copy as it connects
  useEffect(() => {
    for (const environmentId of loaded.current) {
      // A reconnect reads the copy again; it may have changed meanwhile.
      if (!connected.includes(environmentId)) {
        loaded.current.delete(environmentId);
        ready.current.delete(environmentId);
      }
    }
    for (const environmentId of connected) {
      if (loaded.current.has(environmentId)) continue;
      loaded.current.add(environmentId);
      void loadEnvironmentWorkspaces(environmentId, 0, ready.current, loaded.current);
    }
  }, [connected]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- another client may have changed workspaces while this window was in the background
  useEffect(() => {
    const refresh = () => {
      for (const environmentId of loaded.current)
        void loadEnvironmentWorkspaces(environmentId, 0, ready.current, loaded.current);
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
}

/** The workspace a routed thread or draft belongs to; null is Default. */
function routeWorkspaceId(
  routed: RouteProject,
  workspaces: ReadonlyArray<BanneretWorkspace>,
  owners: Readonly<Record<string, ScratchOwners>>,
) {
  // Ownership or a project shell that has not arrived opens the thread in Personal: the pane never
  // stays blank.
  const { project } = routed;
  if (workspaces.length === 0 || !project) return null;
  const draftOwner = scratchDraftOwner(routed.draftKey);
  if (isWorkspaceScratch(project) && draftOwner !== undefined) {
    return effectiveWorkspaceId(draftOwner, workspaces);
  }
  return workspaceIdForThread(routed, project, workspaces, owners);
}

/** {@link routeWorkspaceId} as the stores stand now, for right after a workspace was saved. */
export function readRouteWorkspaceId(routed: RouteProject | null) {
  const state = useWorkspacesStore.getState();
  if (!routed || !Object.hasOwn(state.byEnvironment, routed.environmentId)) return undefined;
  return routeWorkspaceId(
    routed,
    currentWorkspaces(state),
    useScratchOwners.getState().byEnvironment,
  );
}

/** The workspace the route guard puts a thread or draft in, whichever workspace is active. */
export function useRouteWorkspaceId(routed: RouteProject | null) {
  const workspacesLoaded = useWorkspacesLoaded(routed?.environmentId ?? null);
  const workspaces = useWorkspaces();
  const owners = useScratchOwners((state) => state.byEnvironment);
  // The machine's workspace list always settles, so this wait is bounded.
  const loaded = routed !== null && workspacesLoaded;
  const targetId = loaded ? routeWorkspaceId(routed, workspaces, owners) : undefined;
  return { loaded, workspaces, targetId };
}

export function useWorkspaceRouteDecision(routed: RouteProject | null) {
  const { workspaces, targetId } = useRouteWorkspaceId(routed);
  const activeId = useWorkspacesStore((state) => state.activeId);
  const decision =
    targetId === undefined ? undefined : workspaceSwitchTarget({ targetId, workspaces, activeId });
  return { routed, decision, activeId };
}

/** Every thread route shares this confirmation, including links and widened palette searches. */
function useWorkspaceSwitchConfirmation() {
  const { routed, decision, activeId } = useWorkspaceRouteDecision(useRouteProject());
  const routeKey = routed?.key ?? null;
  const admitted = useRef<string | null>(null);
  // A route whose question was answered Cancel; it is not asked again until the route changes.
  const declined = useRef<string | null>(null);
  // Where Cancel goes back to, and the workspace that was active there.
  const previous = useRef({ href: "/", activeId: null as string | null });
  // The project a draft was in while it was in the active workspace: Cancel puts it back there when
  // the draft's own picker moved it out, on the same route.
  const draftHome = useRef<{ href: string; projectRef: ScopedProjectRef } | null>(null);
  const routedProjectId = routed?.project?.id ?? null;
  const routedEnvironmentId = routed?.environmentId ?? null;
  const isDraft = routed?.draftKey !== undefined;
  const current = useRouterState({
    select: (state) =>
      state.status === "idle" &&
      (state.resolvedLocation?.href ?? state.location.href) === state.location.href
        ? state.location.href
        : null,
  });
  const router = useRouter();
  const name = decision?.name;
  const nextId = decision?.id;
  const inWorkspace = decision === null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a workspace confirmation tied to its pending route
  useEffect(() => {
    if (current === null) return;
    if (routeKey === null) {
      const match = router.state.matches.at(-1)?.params;
      if (!match || (!("threadId" in match) && !("draftId" in match))) {
        // Settings and Usage open over a view; Cancel must not reopen them.
        if (!isAppModalPage(router.state.location.pathname)) {
          previous.current = { href: current, activeId };
        }
        admitted.current = null;
        declined.current = null;
      }
      return;
    }
    if (inWorkspace) {
      previous.current = { href: current, activeId };
      admitted.current = routeKey;
      declined.current = null;
      draftHome.current =
        isDraft && routedEnvironmentId !== null && routedProjectId !== null
          ? { href: current, projectRef: scopeProjectRef(routedEnvironmentId, routedProjectId) }
          : null;
      return;
    }
    if (
      admitted.current === routeKey ||
      declined.current === routeKey ||
      name === undefined ||
      nextId === undefined
    )
      return;
    const pending = new AbortController();
    const confirmation = requestConfirmDialog(
      `This thread is in ${name}. Switch workspace?`,
      undefined,
      pending.signal,
    );
    void confirmation?.then((accepted) => {
      if (
        pending.signal.aborted ||
        router.state.location.href !== current ||
        useWorkspacesStore.getState().activeId !== activeId
      )
        return;
      if (accepted) {
        setActiveWorkspace(nextId);
        return;
      }
      declined.current = routeKey;
      const params = router.state.matches.at(-1)?.params;
      const home = draftHome.current;
      if (home?.href === current && params && "draftId" in params) {
        useComposerDraftStore
          .getState()
          .setDraftThreadContext(DraftId.make(String(params.draftId)), {
            projectRef: home.projectRef,
          });
        return;
      }
      // A view from another workspace would only ask again, and so would this one.
      const back = previous.current;
      const href = back.activeId === activeId && back.href !== current ? back.href : "/";
      if (href !== current) {
        discardThreadPreview(router.state.location.pathname);
        void router.navigate({ href, replace: true });
      }
    });
    return () => pending.abort();
  }, [
    activeId,
    current,
    inWorkspace,
    isDraft,
    name,
    nextId,
    routeKey,
    routedEnvironmentId,
    routedProjectId,
    router,
  ]);
}

/**
 * Reads the enrolments of every connected environment: every 2 s while the wizard is open (the
 * selected machine only), every 30 s otherwise, and only while a workspace belongs to a relay. Take and release
 * may run on any of them, so each one's relay person is needed. `status` is local; it never reaches
 * the relay.
 */
function useEnrolmentPolling() {
  const primary = usePrimaryEnvironmentId();
  const connected = useConnectedEnvironmentIds();
  const dialog = useWorkspacesStore((state) => state.dialog);
  const wizardOpen = dialog?.kind === "enterprise";
  const selected = (wizardOpen ? dialog.environmentId : undefined) ?? primary;
  const environmentId = selected !== null && connected.includes(selected) ? selected : null;
  // Every entry, joined or not: reading enrolments is how an entry becomes joined.
  const hasEnterprise = useAllWorkspaces().some((workspace) => workspace.relay !== undefined);
  const others = connected.filter((id) => id !== environmentId).join("\u0000");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the server's enrolment, which changes on the relay's schedule
  useEffect(() => {
    if (environmentId === null || (!wizardOpen && !hasEnterprise)) return;
    void refreshEnrolment(environmentId);
    const timer = setInterval(
      () => void refreshEnrolment(environmentId),
      wizardOpen ? ENROLMENT_POLL_MS.wizard : ENROLMENT_POLL_MS.idle,
    );
    return () => clearInterval(timer);
  }, [environmentId, wizardOpen, hasEnterprise]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- linked environments join and leave relays on their own schedule
  useEffect(() => {
    if (!hasEnterprise || others === "") return;
    const ids = others.split("\u0000") as EnvironmentId[];
    const refresh = () => {
      for (const id of ids) void refreshEnrolment(id);
    };
    refresh();
    const timer = setInterval(refresh, ENROLMENT_POLL_MS.idle);
    return () => clearInterval(timer);
  }, [others, hasEnterprise]);
}

export function WorkspacesHost() {
  useWorkspaceSync();
  useEnrolmentPolling();
  useWorkspaceSwitchConfirmation();
  return (
    <>
      <FeaturesHost />
      <PauseHost />
      <WorkspaceDialog />
      <TaskDialogHost />
      <CompanySearchHost />
      <ScratchOwnersRepairDialog />
    </>
  );
}
