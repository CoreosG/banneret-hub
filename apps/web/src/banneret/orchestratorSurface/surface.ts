// Banneret Hub: the Orchestrator surface's panel tab. One per thread: choosing the entry again shows the
// open tab. A project orchestrator's tab carries its project so the tab icon can wear the project's tint.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";

import { useEnrolmentStore } from "../enrolmentStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { personKey, type SurfaceTab, useSurfaceState } from "./surfaceState";

export interface OrchestratorSurface {
  readonly id: "orchestrator";
  readonly kind: "orchestrator";
  readonly projectId?: string;
}

type Where = { readonly relayOrigin: string; readonly projectId?: string | null };

let routeProject: ScopedProjectRef | null = null;
export function lendOrchestratorOpeningProject(project: ScopedProjectRef | null) {
  routeProject = project;
  return () => {
    routeProject = null;
  };
}

export const openingProjectKey = (ref: ScopedThreadRef, relayOrigin: string) =>
  `${scopedThreadKey(ref)}\u0000${relayOrigin}`;

/** Company chat as a surface of its own, beside the Orchestrator one. */
export interface CompanyChatTab {
  readonly id: "company-chat";
  readonly kind: "company-chat";
}

export function openCompanyChatSurface(ref: ScopedThreadRef) {
  useRightPanelStore
    .getState()
    .openBanneretPanel(ref, { id: "company-chat", kind: "company-chat" });
}

/** Opens the surface beside the thread, on the tab the person last used. */
export function openOrchestratorSurface(ref: ScopedThreadRef, where: Where) {
  useSurfaceState
    .getState()
    .setOpeningProject(openingProjectKey(ref, where.relayOrigin), routeProject);
  useRightPanelStore.getState().openBanneretPanel(ref, {
    id: "orchestrator",
    kind: "orchestrator",
    ...(where.projectId ? { projectId: where.projectId } : {}),
  });
}

function showOrchestratorTab(ref: ScopedThreadRef, where: Where, tab: SurfaceTab) {
  const login = useEnrolmentStore
    .getState()
    .views[ref.environmentId]?.find((view) => view.relayOrigin === where.relayOrigin)?.me?.login;
  const key = personKey(where.relayOrigin, login);
  const state = useSurfaceState.getState();
  state.setTab(key, tab);
  if (tab === "memory" && state.byPerson[key]?.folded.includes("memory-review")) {
    state.toggleFolded(key, "memory-review");
  }
  openOrchestratorSurface(ref, where);
}

/** Opens the Work tab from an Orchestrator entry point. */
export function showOrchestratorWork(ref: ScopedThreadRef, where: Where) {
  showOrchestratorTab(ref, where, "work");
}

export function showOrchestratorSetup(ref: ScopedThreadRef, where: Where) {
  showOrchestratorTab(ref, where, "setup");
}

/** Where the roundup opens To review. */
export function showOrchestratorMemory(ref: ScopedThreadRef, where: Where) {
  showOrchestratorTab(ref, where, "memory");
}
