// Banneret Hub: keeps workspaces loaded from every connected environment, switches to the workspace
// of a thread or draft opened from elsewhere, and hosts the workspace, Task and `/` search dialogs.
import { FeaturesHost } from "./featuresStore";
import { PauseHost } from "./Pause";
import "./nativeSelect.css";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef } from "react";
import { useRouter, useRouterState } from "@tanstack/react-router";

import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import { CompanySearchHost } from "./CompanySearch";
import { ENROLMENT_POLL_MS, refreshEnrolment } from "./enrolmentStore";
import { TaskDialogHost } from "./TaskDialog";
import { useRouteProject, type RouteProject } from "./useRouteProject";
import { WorkspaceDialog } from "./WorkspaceDialog";
import { requestConfirmDialog } from "../confirmDialog";
import { scratchDraftOwner, subscribeScratchOwners, useScratchOwners } from "./scratchOwnership";
import { ScratchOwnersRepairDialog } from "./ScratchOwnersRepair";
import {
  effectiveWorkspaceId,
  isWorkspaceScratch,
  workspaceIdForThread,
  workspaceSwitchTarget,
} from "./workspaces.logic";
import {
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to workspace ownership on connected machines
  useEffect(() => {
    const releases = connected.map(subscribeScratchOwners);
    return () => releases.forEach((release) => release());
  }, [connected]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads each environment's server copy as it connects
  useEffect(() => {
    for (const environmentId of loaded.current) {
      // A reconnect reads the copy again; it may have changed meanwhile.
      if (!connected.includes(environmentId)) loaded.current.delete(environmentId);
    }
    for (const environmentId of connected) {
      if (loaded.current.has(environmentId)) continue;
      loaded.current.add(environmentId);
      void loadEnvironmentWorkspaces(environmentId);
    }
  }, [connected]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- another client may have changed workspaces while this window was in the background
  useEffect(() => {
    const refresh = () => {
      for (const environmentId of loaded.current) void loadEnvironmentWorkspaces(environmentId);
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
}

export function useWorkspaceRouteDecision(routed: RouteProject | null) {
  const project = routed?.project ?? null;
  const workspacesLoaded = useWorkspacesLoaded(routed?.environmentId ?? null);
  const workspaces = useWorkspaces();
  const activeId = useWorkspacesStore((state) => state.activeId);
  const owners = useScratchOwners((state) => state.byEnvironment);
  const draftOwner = scratchDraftOwner(routed?.draftKey);
  let targetId: string | null | undefined;
  // The machine's workspace list always settles, so this wait is bounded. Ownership or a project
  // shell that has not arrived opens the thread in Personal: the pane never stays blank.
  if (routed && workspacesLoaded) {
    if (workspaces.length === 0 || !project) {
      targetId = null;
    } else if (isWorkspaceScratch(project) && draftOwner !== undefined) {
      targetId = effectiveWorkspaceId(draftOwner, workspaces);
    } else {
      targetId = workspaceIdForThread(routed, project, workspaces, owners);
    }
  }
  const decision =
    targetId === undefined ? undefined : workspaceSwitchTarget({ targetId, workspaces, activeId });
  return { routed, targetId, decision, activeId };
}

/** Every thread route shares this confirmation, including links and widened palette searches. */
function useWorkspaceSwitchConfirmation() {
  const { routed, decision, activeId } = useWorkspaceRouteDecision(useRouteProject());
  const routeKey = routed?.key ?? null;
  const admitted = useRef<string | null>(null);
  const previous = useRef("/");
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
        previous.current = current;
        admitted.current = null;
      }
      return;
    }
    if (inWorkspace) {
      previous.current = current;
      admitted.current = routeKey;
      return;
    }
    if (admitted.current === routeKey || name === undefined || nextId === undefined) return;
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
      if (accepted) setActiveWorkspace(nextId);
      else void router.navigate({ href: previous.current, replace: true });
    });
    return () => pending.abort();
  }, [activeId, current, inWorkspace, name, nextId, routeKey, router]);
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
