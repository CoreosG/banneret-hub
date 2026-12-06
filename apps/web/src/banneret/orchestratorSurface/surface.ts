// Banneret Hub: the Orchestrator surface's panel tab. One per thread: choosing the entry again shows the
// open tab. A project orchestrator's tab carries its project so the tab icon can wear the project's tint.
import type { ScopedThreadRef } from "@t3tools/contracts";

import { useEnrolmentStore } from "../enrolmentStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { personKey, useSurfaceState } from "./surfaceState";

export interface OrchestratorSurface {
  readonly id: "orchestrator";
  readonly kind: "orchestrator";
  readonly projectId?: string;
}

type Where = { readonly relayOrigin: string; readonly projectId?: string | null };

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
  useRightPanelStore.getState().openBanneretPanel(ref, {
    id: "orchestrator",
    kind: "orchestrator",
    ...(where.projectId ? { projectId: where.projectId } : {}),
  });
}

/** The same, on the Work tab: where the sidebar's Needs you lands. */
export function showOrchestratorWork(ref: ScopedThreadRef, where: Where) {
  const login = useEnrolmentStore
    .getState()
    .views[ref.environmentId]?.find((view) => view.relayOrigin === where.relayOrigin)?.me?.login;
  useSurfaceState.getState().setTab(personKey(where.relayOrigin, login), "work");
  openOrchestratorSurface(ref, where);
}
